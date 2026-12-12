package com.bookreader.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import java.io.File

/**
 * Foreground MediaSession service keeping Phonon 31M TTS playback alive with the screen off
 * and exposing lock-screen / notification transport actions back into Rust via JNI.
 */
class BookReaderPlaybackService : Service() {

    private var mediaSession: MediaSession? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var audioManager: AudioManager? = null
    private var focusRequest: AudioFocusRequest? = null
    private var noisyReceiverRegistered = false
    private var isForeground = false
    private var hasAudioFocus = false
    private var pausedByTransientFocusLoss = false
    private var awaitingTransientPauseAck = false
    private var pendingAutoResume = false
    private var focusSuppressedByKeepPlaying = false
    private var focusRequestWillPauseWhenDucked: Boolean? = null
    private var focusRequestContentType: Int? = null
    private var lastStartId: Int = -1
    private var cachedCoverPath: String? = null
    private var cachedCoverBitmap: Bitmap? = null

    private val duckRestoreRunnable = Runnable {
        safeNativeSetDucking(false)
    }

    private val audioFocusChangeListener = AudioManager.OnAudioFocusChangeListener { change ->
        handleAudioFocusChange(change)
    }

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
                pausedByTransientFocusLoss = false
                awaitingTransientPauseAck = false
                pendingAutoResume = false
                focusSuppressedByKeepPlaying = false
                abandonAudioFocus()
                safeNativeAction(ACTION_PAUSE)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        appContext = applicationContext
        instance = this
        safeBindJvm()
        ensureNotificationChannel()

        audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager

        mediaSession = MediaSession(this, "BookReaderSession").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() {
                    pausedByTransientFocusLoss = false
                    awaitingTransientPauseAck = false
                    pendingAutoResume = false
                    focusSuppressedByKeepPlaying = false
                    if (requestAudioFocus()) {
                        safeNativeAction(ACTION_PLAY)
                    } else {
                        safeNativeAction(ACTION_PAUSE)
                    }
                }

                override fun onPause() {
                    pausedByTransientFocusLoss = false
                    awaitingTransientPauseAck = false
                    pendingAutoResume = false
                    focusSuppressedByKeepPlaying = false
                    abandonAudioFocus()
                    safeNativeAction(ACTION_PAUSE)
                }

                override fun onStop() {
                    pausedByTransientFocusLoss = false
                    awaitingTransientPauseAck = false
                    pendingAutoResume = false
                    focusSuppressedByKeepPlaying = false
                    abandonAudioFocus()
                    safeNativeAction(ACTION_PAUSE)
                }

                override fun onSkipToNext() {
                    safeNativeAction(ACTION_NEXT)
                }

                override fun onSkipToPrevious() {
                    safeNativeAction(ACTION_PREV)
                }
            })
            isActive = true
        }

        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "BookReader::TtsWakeLock").apply {
            setReferenceCounted(false)
        }

        val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(noisyReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(noisyReceiver, filter)
        }
        noisyReceiverRegistered = true
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStartId = startId
        when (intent?.action) {
            INTENT_ACTION_PLAY -> {
                pausedByTransientFocusLoss = false
                awaitingTransientPauseAck = false
                pendingAutoResume = false
                focusSuppressedByKeepPlaying = false
                if (requestAudioFocus()) {
                    safeNativeAction(ACTION_PLAY)
                } else {
                    safeNativeAction(ACTION_PAUSE)
                }
            }
            INTENT_ACTION_PAUSE -> {
                pausedByTransientFocusLoss = false
                awaitingTransientPauseAck = false
                pendingAutoResume = false
                focusSuppressedByKeepPlaying = false
                abandonAudioFocus()
                safeNativeAction(ACTION_PAUSE)
            }
            INTENT_ACTION_PREV -> safeNativeAction(ACTION_PREV)
            INTENT_ACTION_NEXT -> safeNativeAction(ACTION_NEXT)
            else -> {
                val title = if (hasNativeState) currentTitle else (intent?.getStringExtra(EXTRA_TITLE) ?: currentTitle)
                val coverPath = if (hasNativeState) currentCoverPath else intent?.getStringExtra(EXTRA_COVER_PATH)
                val playing = if (hasNativeState) currentPlaying else (intent?.getBooleanExtra(EXTRA_PLAYING, currentPlaying) ?: currentPlaying)
                val paused = if (hasNativeState) currentPaused else (intent?.getBooleanExtra(EXTRA_PAUSED, currentPaused) ?: currentPaused)
                applyState(title, coverPath, playing, paused)
            }
        }
        return START_NOT_STICKY
    }

    private fun startForegroundCompat(notification: Notification): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun loadCoverBitmap(path: String?): Bitmap? {
        val cleanPath = path?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanPath == null) {
            cachedCoverPath = null
            cachedCoverBitmap = null
            return null
        }
        val existing = cachedCoverBitmap
        if (cleanPath == cachedCoverPath && existing != null && !existing.isRecycled) {
            return existing
        }
        return try {
            val file = File(cleanPath)
            if (!file.isFile) {
                cachedCoverPath = null
                cachedCoverBitmap = null
                return null
            }
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(cleanPath, bounds)
            val srcW = bounds.outWidth
            val srcH = bounds.outHeight
            if (srcW <= 0 || srcH <= 0) {
                return null
            }
            var sampleSize = 1
            while (srcW / (sampleSize * 2) >= MAX_COVER_PX && srcH / (sampleSize * 2) >= MAX_COVER_PX) {
                sampleSize *= 2
            }
            val decodeOpts = BitmapFactory.Options().apply {
                inSampleSize = sampleSize
                inPreferredConfig = Bitmap.Config.ARGB_8888
            }
            val decoded = BitmapFactory.decodeFile(cleanPath, decodeOpts) ?: return null
            val maxDim = maxOf(decoded.width, decoded.height)
            val finalBitmap = if (maxDim > MAX_COVER_PX) {
                val scale = MAX_COVER_PX.toFloat() / maxDim.toFloat()
                val dstW = (decoded.width * scale).toInt().coerceAtLeast(1)
                val dstH = (decoded.height * scale).toInt().coerceAtLeast(1)
                val scaled = Bitmap.createScaledBitmap(decoded, dstW, dstH, true)
                if (scaled !== decoded) {
                    decoded.recycle()
                }
                scaled
            } else {
                decoded
            }
            cachedCoverPath = cleanPath
            cachedCoverBitmap = finalBitmap
            finalBitmap
        } catch (_: Throwable) {
            null
        }
    }

    private fun applyState(title: String, coverPath: String?, playing: Boolean, paused: Boolean) {
        currentTitle = title
        currentCoverPath = coverPath?.takeIf { it.isNotBlank() }
        currentPlaying = playing
        currentPaused = paused

        if (playing) {
            if (!awaitingTransientPauseAck) {
                pausedByTransientFocusLoss = false
                pendingAutoResume = false
                if (!hasAudioFocus && !focusSuppressedByKeepPlaying && !requestAudioFocus()) {
                    safeNativeAction(ACTION_PAUSE)
                }
                acquireWakeLockInternal()
            }
        } else {
            awaitingTransientPauseAck = false
            setDucked(false)
            focusSuppressedByKeepPlaying = false
            releaseWakeLockInternal()
            if (!(paused && (pausedByTransientFocusLoss || pendingAutoResume))) {
                pausedByTransientFocusLoss = false
                pendingAutoResume = false
                abandonAudioFocus()
            }
        }

        val stateCode = when {
            playing -> PlaybackState.STATE_PLAYING
            paused -> PlaybackState.STATE_PAUSED
            else -> PlaybackState.STATE_STOPPED
        }

        val actions = PlaybackState.ACTION_PLAY or
            PlaybackState.ACTION_PAUSE or
            PlaybackState.ACTION_PLAY_PAUSE or
            PlaybackState.ACTION_SKIP_TO_NEXT or
            PlaybackState.ACTION_SKIP_TO_PREVIOUS or
            PlaybackState.ACTION_STOP

        val coverBitmap = loadCoverBitmap(currentCoverPath)
        val metaBuilder = MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, "BookReader — Phonon 31M")
        if (coverBitmap != null) {
            metaBuilder
                .putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, coverBitmap)
                .putBitmap(MediaMetadata.METADATA_KEY_ART, coverBitmap)
                .putBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON, coverBitmap)
        }
        mediaSession?.setMetadata(metaBuilder.build())
        mediaSession?.setPlaybackState(
            PlaybackState.Builder()
                .setActions(actions)
                .setState(stateCode, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1.0f)
                .build()
        )

        val notification = buildNotification(title, coverBitmap, playing)
        if (playing || paused) {
            if (!isForeground) {
                isForeground = startForegroundCompat(notification)
            } else {
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.notify(NOTIFICATION_ID, notification)
            }
        } else {
            if (!isForeground && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundCompat(notification)
            }
            isForeground = false
            stopForeground(STOP_FOREGROUND_REMOVE)
            if (lastStartId >= 0) {
                stopSelf(lastStartId)
            } else {
                stopSelf()
            }
        }
    }

    private fun buildNotification(title: String, coverBitmap: Bitmap?, playing: Boolean): Notification {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val contentIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent ?: Intent(),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val prevIntent = servicePendingIntent(INTENT_ACTION_PREV, 10)
        val toggleIntent = servicePendingIntent(
            if (playing) INTENT_ACTION_PAUSE else INTENT_ACTION_PLAY,
            11
        )
        val nextIntent = servicePendingIntent(INTENT_ACTION_NEXT, 12)

        val toggleLabel = if (playing) "Pause" else "Play"
        val toggleIcon = if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play

        val builder = Notification.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(if (playing) "Reading aloud (Phonon 31M)" else "Paused")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentIntent(contentIntent)
            .setOngoing(playing)
            .addAction(
                Notification.Action.Builder(
                    android.R.drawable.ic_media_previous,
                    "Previous",
                    prevIntent
                ).build()
            )
            .addAction(
                Notification.Action.Builder(toggleIcon, toggleLabel, toggleIntent).build()
            )
            .addAction(
                Notification.Action.Builder(
                    android.R.drawable.ic_media_next,
                    "Next",
                    nextIntent
                ).build()
            )
            .setStyle(
                Notification.MediaStyle()
                    .setMediaSession(mediaSession?.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )
        if (coverBitmap != null) {
            builder.setLargeIcon(coverBitmap)
        }
        return builder.build()
    }

    private fun servicePendingIntent(action: String, reqCode: Int): PendingIntent {
        val intent = Intent(this, BookReaderPlaybackService::class.java).apply {
            this.action = action
        }
        return PendingIntent.getService(
            this,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun setDucked(ducked: Boolean) {
        mainHandler.removeCallbacks(duckRestoreRunnable)
        safeNativeSetDucking(ducked)
        if (ducked) {
            mainHandler.postDelayed(duckRestoreRunnable, DUCK_RESTORE_FALLBACK_MS)
        }
    }

    private fun handleAudioFocusChange(change: Int) {
        when (change) {
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                when (notificationPolicy) {
                    POLICY_NOTIF_DUCK -> {
                        setDucked(true)
                    }
                    POLICY_NOTIF_PAUSE_RESUME -> {
                        setDucked(false)
                        hasAudioFocus = false
                        pendingAutoResume = false
                        if (currentPlaying) {
                            pausedByTransientFocusLoss = true
                            awaitingTransientPauseAck = true
                            safeNativeAction(ACTION_PAUSE)
                        }
                    }
                    else -> {
                        setDucked(false)
                        hasAudioFocus = false
                        pausedByTransientFocusLoss = false
                        awaitingTransientPauseAck = false
                        pendingAutoResume = false
                        abandonAudioFocus()
                        if (currentPlaying) {
                            safeNativeAction(ACTION_PAUSE)
                        }
                    }
                }
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                setDucked(false)
                hasAudioFocus = false
                if (transientPolicy == POLICY_TRANSIENT_PAUSE_RESUME) {
                    pendingAutoResume = false
                    if (currentPlaying) {
                        pausedByTransientFocusLoss = true
                        awaitingTransientPauseAck = true
                        safeNativeAction(ACTION_PAUSE)
                    }
                } else {
                    pausedByTransientFocusLoss = false
                    awaitingTransientPauseAck = false
                    pendingAutoResume = false
                    abandonAudioFocus()
                    if (currentPlaying) {
                        safeNativeAction(ACTION_PAUSE)
                    }
                }
            }
            AudioManager.AUDIOFOCUS_LOSS -> {
                setDucked(false)
                hasAudioFocus = false
                pausedByTransientFocusLoss = false
                awaitingTransientPauseAck = false
                pendingAutoResume = false
                if (otherMediaPolicy == POLICY_OTHER_KEEP_PLAYING) {
                    focusSuppressedByKeepPlaying = true
                } else {
                    focusSuppressedByKeepPlaying = false
                    abandonAudioFocus()
                    if (currentPlaying) {
                        safeNativeAction(ACTION_PAUSE)
                    }
                }
            }
            AudioManager.AUDIOFOCUS_GAIN -> {
                setDucked(false)
                hasAudioFocus = true
                focusSuppressedByKeepPlaying = false
                awaitingTransientPauseAck = false
                if (pausedByTransientFocusLoss) {
                    pausedByTransientFocusLoss = false
                    if (currentPaused || currentPlaying) {
                        pendingAutoResume = true
                        safeNativeAction(ACTION_PLAY)
                    }
                }
            }
        }
    }

    private fun onAudioFocusPolicyChanged() {
        setDucked(false)
        if (otherMediaPolicy != POLICY_OTHER_KEEP_PLAYING) {
            focusSuppressedByKeepPlaying = false
        }
        if (pausedByTransientFocusLoss &&
            notificationPolicy != POLICY_NOTIF_PAUSE_RESUME &&
            transientPolicy != POLICY_TRANSIENT_PAUSE_RESUME
        ) {
            pausedByTransientFocusLoss = false
            awaitingTransientPauseAck = false
            pendingAutoResume = false
            abandonAudioFocus()
        }

        val willPauseWhenDucked = notificationPolicy != POLICY_NOTIF_DUCK
        val contentType = if (willPauseWhenDucked) {
            AudioAttributes.CONTENT_TYPE_SPEECH
        } else {
            AudioAttributes.CONTENT_TYPE_MUSIC
        }
        if (focusRequest != null &&
            (focusRequestWillPauseWhenDucked != willPauseWhenDucked || focusRequestContentType != contentType)
        ) {
            if (hasAudioFocus) {
                abandonAudioFocus()
                focusRequest = null
                focusRequestWillPauseWhenDucked = null
                focusRequestContentType = null
                if (currentPlaying && !requestAudioFocus()) {
                    safeNativeAction(ACTION_PAUSE)
                }
            } else if (!pausedByTransientFocusLoss) {
                focusRequest = null
                focusRequestWillPauseWhenDucked = null
                focusRequestContentType = null
            }
        }
    }

    private fun requestAudioFocus(): Boolean {
        val am = audioManager ?: return true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val willPauseWhenDucked = notificationPolicy != POLICY_NOTIF_DUCK
            val contentType = if (willPauseWhenDucked) {
                AudioAttributes.CONTENT_TYPE_SPEECH
            } else {
                AudioAttributes.CONTENT_TYPE_MUSIC
            }
            if (focusRequest == null ||
                focusRequestWillPauseWhenDucked != willPauseWhenDucked ||
                focusRequestContentType != contentType
            ) {
                focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setWillPauseWhenDucked(willPauseWhenDucked)
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(contentType)
                            .build()
                    )
                    .setOnAudioFocusChangeListener(audioFocusChangeListener, mainHandler)
                    .build()
                focusRequestWillPauseWhenDucked = willPauseWhenDucked
                focusRequestContentType = contentType
            }
            val res = focusRequest?.let { am.requestAudioFocus(it) } ?: AudioManager.AUDIOFOCUS_REQUEST_FAILED
            hasAudioFocus = res == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            return hasAudioFocus
        }
        hasAudioFocus = true
        return true
    }

    private fun abandonAudioFocus() {
        setDucked(false)
        hasAudioFocus = false
        val am = audioManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            focusRequest?.let { am.abandonAudioFocusRequest(it) }
        }
    }

    private fun acquireWakeLockInternal() {
        val wl = wakeLock ?: return
        if (!wl.isHeld) {
            wl.acquire(4 * 60 * 60 * 1000L)
        }
    }

    private fun releaseWakeLockInternal() {
        val wl = wakeLock ?: return
        if (wl.isHeld) {
            wl.release()
        }
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val existing = nm.getNotificationChannel(CHANNEL_ID)
            if (existing == null) {
                val ch = NotificationChannel(
                    CHANNEL_ID,
                    "BookReader Narration",
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = "Controls for offline audiobook narration"
                    setShowBadge(false)
                }
                nm.createNotificationChannel(ch)
            }
        }
    }

    override fun onDestroy() {
        isForeground = false
        pausedByTransientFocusLoss = false
        awaitingTransientPauseAck = false
        pendingAutoResume = false
        focusSuppressedByKeepPlaying = false
        setDucked(false)
        releaseWakeLockInternal()
        abandonAudioFocus()
        if (noisyReceiverRegistered) {
            unregisterReceiver(noisyReceiver)
            noisyReceiverRegistered = false
        }
        mediaSession?.release()
        mediaSession = null
        cachedCoverPath = null
        cachedCoverBitmap = null
        if (instance === this) instance = null
        super.onDestroy()
        if (currentPlaying || currentPaused) {
            appContext?.let { ctx ->
                mainHandler.post {
                    try {
                        syncFromApp(ctx, currentTitle, currentCoverPath, currentPlaying, currentPaused)
                    } catch (_: Exception) {
                    }
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL_ID = "bookreader_playback"
        private const val NOTIFICATION_ID = 4101
        private const val MAX_COVER_PX = 384

        private const val ACTION_PLAY = 0
        private const val ACTION_PAUSE = 1
        private const val ACTION_TOGGLE = 2
        private const val ACTION_NEXT = 3
        private const val ACTION_PREV = 4

        private const val INTENT_ACTION_PLAY = "com.bookreader.android.ACTION_PLAY"
        private const val INTENT_ACTION_PAUSE = "com.bookreader.android.ACTION_PAUSE"
        private const val INTENT_ACTION_PREV = "com.bookreader.android.ACTION_PREV"
        private const val INTENT_ACTION_NEXT = "com.bookreader.android.ACTION_NEXT"

        private const val EXTRA_TITLE = "title"
        private const val EXTRA_COVER_PATH = "cover_path"
        private const val EXTRA_PLAYING = "playing"
        private const val EXTRA_PAUSED = "paused"

        private const val POLICY_NOTIF_DUCK = 0
        private const val POLICY_NOTIF_PAUSE_RESUME = 1
        private const val POLICY_NOTIF_PAUSE_STAY = 2
        private const val POLICY_TRANSIENT_PAUSE_RESUME = 0
        private const val POLICY_TRANSIENT_PAUSE_STAY = 1
        private const val POLICY_OTHER_PAUSE_STAY = 0
        private const val POLICY_OTHER_KEEP_PLAYING = 1
        private const val DUCK_RESTORE_FALLBACK_MS = 15_000L

        @Volatile
        private var appContext: Context? = null
        @Volatile
        private var instance: BookReaderPlaybackService? = null
        @Volatile
        private var notificationPolicy: Int = POLICY_NOTIF_DUCK
        @Volatile
        private var transientPolicy: Int = POLICY_TRANSIENT_PAUSE_RESUME
        @Volatile
        private var otherMediaPolicy: Int = POLICY_OTHER_PAUSE_STAY
        @Volatile
        private var currentTitle: String = "BookReader"
        @Volatile
        private var currentCoverPath: String? = null
        @Volatile
        private var currentPlaying: Boolean = false
        @Volatile
        private var currentPaused: Boolean = false
        @Volatile
        private var hasNativeState: Boolean = false

        private val mainHandler = Handler(Looper.getMainLooper())
        private val exportWakeLockLock = Any()
        @Volatile
        private var exportWakeLock: PowerManager.WakeLock? = null

        @JvmStatic
        fun initAppContext(context: Context) {
            appContext = context.applicationContext
        }

        @JvmStatic
        external fun nativeBindJvm()

        @JvmStatic
        external fun nativeOnMediaAction(action: Int)

        @JvmStatic
        external fun nativeSetAudioDucking(ducked: Boolean)

        private fun safeBindJvm() {
            try {
                nativeBindJvm()
            } catch (_: UnsatisfiedLinkError) {
            }
        }

        private fun safeNativeAction(action: Int) {
            try {
                nativeOnMediaAction(action)
            } catch (_: UnsatisfiedLinkError) {
            }
        }

        private fun safeNativeSetDucking(ducked: Boolean) {
            try {
                nativeSetAudioDucking(ducked)
            } catch (_: UnsatisfiedLinkError) {
            }
        }

        @JvmStatic
        fun updateAudioFocusPolicyFromNative(
            notificationBehavior: Int,
            transientBehavior: Int,
            otherMediaBehavior: Int
        ) {
            notificationPolicy = when (notificationBehavior) {
                POLICY_NOTIF_DUCK, POLICY_NOTIF_PAUSE_RESUME, POLICY_NOTIF_PAUSE_STAY -> notificationBehavior
                else -> POLICY_NOTIF_DUCK
            }
            transientPolicy = when (transientBehavior) {
                POLICY_TRANSIENT_PAUSE_RESUME, POLICY_TRANSIENT_PAUSE_STAY -> transientBehavior
                else -> POLICY_TRANSIENT_PAUSE_RESUME
            }
            otherMediaPolicy = when (otherMediaBehavior) {
                POLICY_OTHER_PAUSE_STAY, POLICY_OTHER_KEEP_PLAYING -> otherMediaBehavior
                else -> POLICY_OTHER_PAUSE_STAY
            }
            mainHandler.post {
                instance?.onAudioFocusPolicyChanged()
            }
        }

        @JvmStatic
        fun updatePlaybackStateFromNative(
            title: String,
            coverPath: String,
            playing: Boolean,
            paused: Boolean
        ) {
            currentTitle = title
            currentCoverPath = coverPath.takeIf { it.isNotBlank() }
            currentPlaying = playing
            currentPaused = paused
            hasNativeState = true
            mainHandler.post {
                val svc = instance
                if (svc != null) {
                    svc.applyState(currentTitle, currentCoverPath, currentPlaying, currentPaused)
                } else if (currentPlaying || currentPaused) {
                    appContext?.let { ctx ->
                        try {
                            syncFromApp(ctx, currentTitle, currentCoverPath, currentPlaying, currentPaused)
                        } catch (_: Exception) {
                        }
                    }
                }
            }
        }

        @JvmStatic
        fun setWakeLockFromNative(hold: Boolean) {
            synchronized(exportWakeLockLock) {
                if (hold) {
                    val ctx = appContext ?: instance?.applicationContext ?: return
                    val wl = exportWakeLock ?: (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager)
                        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "BookReader::ExportWakeLock")
                        .apply { setReferenceCounted(false) }
                        .also { exportWakeLock = it }
                    if (!wl.isHeld) {
                        wl.acquire(4 * 60 * 60 * 1000L)
                    }
                } else {
                    val wl = exportWakeLock ?: return
                    if (wl.isHeld) {
                        wl.release()
                    }
                }
            }
        }

        fun syncFromApp(
            context: Context,
            title: String,
            coverPath: String?,
            playing: Boolean,
            paused: Boolean
        ) {
            val intent = Intent(context, BookReaderPlaybackService::class.java).apply {
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_COVER_PATH, coverPath ?: "")
                putExtra(EXTRA_PLAYING, playing)
                putExtra(EXTRA_PAUSED, paused)
            }
            if ((playing || paused) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else if (instance != null) {
                context.startService(intent)
            }
        }
    }
}

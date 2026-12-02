import { describe, expect, it, vi } from "vitest";
import {
  computePdfCoverViewportScale,
  encodeCanvasToCoverBytes,
} from "../src/components/pdf_viewer";

describe("pdf_viewer cover helpers", () => {
  it("computes cover viewport scales clamped cleanly across page sizes", () => {
    // Standard portrait US Letter (612x792) -> longest edge 792 -> 400 / 792
    expect(computePdfCoverViewportScale(612, 792, 400)).toBeCloseTo(400 / 792, 5);
    // Wide landscape slide (1920x1080) -> longest edge 1920 -> 400 / 1920
    expect(computePdfCoverViewportScale(1920, 1080, 400)).toBeCloseTo(400 / 1920, 5);
    // Huge architectural poster clamps at minimum 0.1
    expect(computePdfCoverViewportScale(10000, 8000, 400)).toBe(0.1);
    // Tiny page clamps at maximum 2.0
    expect(computePdfCoverViewportScale(100, 120, 400)).toBe(2.0);
    // Invalid / zero dimensions fall back safely to 1
    expect(computePdfCoverViewportScale(0, 500, 400)).toBe(1);
    expect(computePdfCoverViewportScale(Number.NaN, 500, 400)).toBe(1);
  });

  it("encodes canvas to JPEG bytes and falls back to PNG or null cleanly", async () => {
    const jpegBlob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: "image/jpeg" });
    const pngBlob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });

    const canvasWithJpeg = {
      toBlob: vi.fn((cb: (b: Blob | null) => void) => cb(jpegBlob)),
    } as unknown as HTMLCanvasElement;
    const jpegBytes = await encodeCanvasToCoverBytes(canvasWithJpeg);
    expect(Array.from(jpegBytes!)).toEqual([0xff, 0xd8, 0xff, 0xe0]);

    const canvasWithPngFallback = {
      toBlob: vi.fn((cb: (b: Blob | null) => void, mime: string) =>
        cb(mime === "image/png" ? pngBlob : null),
      ),
    } as unknown as HTMLCanvasElement;
    const pngBytes = await encodeCanvasToCoverBytes(canvasWithPngFallback);
    expect(Array.from(pngBytes!)).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const emptyCanvas = {
      toBlob: vi.fn((cb: (b: Blob | null) => void) => cb(null)),
    } as unknown as HTMLCanvasElement;
    expect(await encodeCanvasToCoverBytes(emptyCanvas)).toBeNull();
  });
});

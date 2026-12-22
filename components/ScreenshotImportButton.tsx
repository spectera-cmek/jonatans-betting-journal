"use client";

// Knapp: välj en eller flera kvitto-skärmdumpar. useReceiptBatch tolkar dem.
// Bilden komprimeras klientsidigt (canvas → JPEG, max 1600 px långsida) så att
// råa mobilskärmdumpar klarar Vercels body-gräns och HEIC normaliseras bort.

import { useRef } from "react";
import { I, IC } from "./icons";

const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.85;

export async function fileToJpegBase64(file: File): Promise<string> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Kunde inte läsa bilden — spara skärmdumpen som JPEG/PNG och försök igen");
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Kunde inte bearbeta bilden");
  ctx.fillStyle = "#fff"; // transparenta PNG:er ska inte bli svarta i JPEG
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", JPEG_QUALITY));
  if (!blob) throw new Error("Kunde inte bearbeta bilden");
  const dataUrl = await new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.onerror = () => rej(new Error("Kunde inte bearbeta bilden"));
    r.readAsDataURL(blob);
  });
  return dataUrl.slice(dataUrl.indexOf(",") + 1);
}

interface Props {
  /** Bilderna tolkas; knappen väntar. */
  busy: boolean;
  onFiles: (files: File[]) => void;
}

export function ScreenshotImportButton({ busy, onFiles }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []));
          e.target.value = ""; // samma fil ska kunna väljas igen
        }}
      />
      <button
        className="ap-btn ghost"
        onClick={() => inputRef.current?.click()}
        disabled={busy}
        aria-busy={busy}
        aria-label="Logga spel från kvitton"
        title="Logga spel från ett eller flera kvitton"
      >
        <I p={IC.upload} size={15} />
        <span className="ap-hide-sm">{busy ? "Tolkar kvitto…" : "Från kvitto"}</span>
      </button>
    </>
  );
}

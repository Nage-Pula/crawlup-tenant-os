"""Pre-processing for OCR: grayscale, contrast, deskew and resize. Everything stays in memory; nothing is written to disk."""
import io

import cv2
import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = 60_000_000  # refuse decompression bombs
MAX_SIDE = 2200
MIN_SIDE = 1000
MAX_PDF_PAGES = 3


def _deskew(gray: np.ndarray) -> np.ndarray:
    try:
        thr = cv2.threshold(cv2.bitwise_not(gray), 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)[1]
        coords = np.column_stack(np.where(thr > 0))
        if len(coords) < 500:
            return gray
        angle = cv2.minAreaRect(coords)[-1]
        angle = -(90 + angle) if angle < -45 else -angle
        if abs(angle) < 0.5 or abs(angle) > 15:
            return gray
        h, w = gray.shape
        m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
        return cv2.warpAffine(gray, m, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    except Exception:
        return gray


def preprocess_array(rgb: np.ndarray) -> np.ndarray:
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    h, w = gray.shape
    longest = max(h, w)
    if longest > MAX_SIDE:
        scale = MAX_SIDE / longest
    elif longest < MIN_SIDE:
        scale = MIN_SIDE / longest
    else:
        scale = 1.0
    if scale != 1.0:
        gray = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC if scale > 1 else cv2.INTER_AREA)
    gray = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(gray)
    gray = _deskew(gray)
    return gray


def images_from_bytes(buf: bytes, kind: str):
    """A list of pre-processed grayscale pages for an image or a PDF."""
    if kind == "pdf":
        import fitz  # PyMuPDF

        pages = []
        with fitz.open(stream=buf, filetype="pdf") as doc:
            for i, page in enumerate(doc):
                if i >= MAX_PDF_PAGES:
                    break
                pix = page.get_pixmap(dpi=200, colorspace=fitz.csRGB)
                arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3)
                pages.append(preprocess_array(arr))
        return pages
    img = Image.open(io.BytesIO(buf))
    img = img.convert("RGB")
    return [preprocess_array(np.array(img))]

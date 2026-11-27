"""What an upload really is, from its first bytes. The filename and the content type the client sent are never trusted."""

MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_PDF_BYTES = 10 * 1024 * 1024


def sniff(buf: bytes):
    if len(buf) < 12:
        return None
    if buf[:3] == b"\xff\xd8\xff":
        return "jpg"
    if buf[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if buf[:4] == b"RIFF" and buf[8:12] == b"WEBP":
        return "webp"
    if buf[:5] == b"%PDF-":
        return "pdf"
    return None

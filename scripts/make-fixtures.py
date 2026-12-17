"""Create tiny independent PDF sources for native reader acceptance; no external library."""
from pathlib import Path
import hashlib
import json

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "test/fixtures"
TARGET.mkdir(parents=True, exist_ok=True)


def pdf(name, heading, size, rotate_second, bookmarks=True, paragraphs=()):
    outline = b" /Outlines 9 0 R" if bookmarks else b""
    objects = [b"<< /Type /Catalog /Pages 2 0 R" + outline + b" /Names << /Dests << /Names [(start) [3 0 R /Fit]] >> >> >>",
               b"<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>"]
    width, height = size
    for page in range(2):
        page_object = (f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] "
                       f"/Resources << /Font << /F1 7 0 R >> >> /Contents {4 + page * 2} 0 R "
                       f"/Rotate {rotate_second if page else 0}" + (" /Annots [11 0 R]" if not page else "") + " >>").encode()
        text = (heading + f" - page {page + 1}").replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        stream = (f"BT /F1 16 Tf 35 {height - 60} Td ({text}) Tj "
                  "0 -35 Td /F1 11 Tf (Independent source PDF. Shared search token: attachment.) Tj ET").encode()
        if paragraphs:
            extra = []
            for paragraph in paragraphs:
                escaped = paragraph.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
                extra.append(f"0 -25 Td ({escaped}) Tj")
            stream = stream[:-2] + " ".join(extra).encode() + b" ET"
        objects.extend([page_object, f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream"])
    objects.extend([b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
                    b"<< /Producer (Zotero Suppl native test fixtures) >>",
                    b"<< /Type /Outlines /First 10 0 R /Last 10 0 R /Count 1 >>",
                    b"<< /Title (Second source page) /Parent 9 0 R /Dest [5 0 R /Fit] >>",
                    b"<< /Type /Annot /Subtype /Link /Rect [35 300 240 320] /Border [0 0 0] /Dest [5 0 R /Fit] >>"])
    result = bytearray(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for number, data in enumerate(objects, 1):
        offsets.append(len(result))
        result += f"{number} 0 obj\n".encode() + data + b"\nendobj\n"
    xref = len(result)
    result += f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode()
    result += b"".join(f"{offset:010} 00000 n \n".encode() for offset in offsets[1:])
    result += f"trailer\n<< /Size {len(offsets)} /Root 1 0 R /Info 8 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    for number, offset in enumerate(offsets[1:], 1):
        assert result[offset:].startswith(f"{number} 0 obj".encode())
    assert result[xref:].startswith(b"xref\n") and result.endswith(b"%%EOF\n")
    assert bookmarks or b"/Outlines 9 0 R" not in result
    (TARGET / name).write_bytes(result)
    return {"filename": name, "pages": 2, "size": size, "rotationSecond": rotate_second,
            "sha256": hashlib.sha256(result).hexdigest()}


sources = [pdf("Paper.pdf", "Main Article", (320, 440), 0),
           pdf("Paper_supplementary.pdf", "Supplementary Information", (360, 480), 90),
           pdf("Paper_supplementary_updated.pdf", "Supplementary Information Version 2", (360, 480), 90),
           pdf("NoOutline_main.pdf", "Bookmark-free main article", (320, 440), 0, False),
           pdf("NoOutline_supplement.pdf", "Bookmark-free supplementary information", (360, 480), 90, False),
           pdf("Identify_article.pdf", "Photoredox reactions in continuous flow", (612, 792), 0, False,
               ("Authors: Fixture Author", "DOI: 10.5555/photoredox", "ABSTRACT: We optimize reaction conditions.", "1. Introduction")),
           pdf("Identify_support.pdf", "Supporting Information - photoredox reactions", (612, 792), 0, False),
           pdf("Identify_report.pdf", "Peer Review File - photoredox reactions", (612, 792), 0, False)]
(TARGET / "measurements.csv").write_text("time,value\n0,1\n1,2\n", encoding="utf-8", newline="\n")
(TARGET / "manifest.json").write_text(json.dumps(sources, indent=2) + "\n", encoding="utf-8", newline="\n")
print(f"Created {len(sources)} independent PDF fixtures and a CSV")

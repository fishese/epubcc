import sys
from pypdf import PdfReader

reader = PdfReader(sys.argv[1])
password = sys.argv[2] if len(sys.argv) > 2 else ""
if reader.is_encrypted:
    if reader.decrypt(password) == 0:
        sys.exit("decrypt failed")
parts = []
for page in reader.pages:
    parts.append(page.extract_text() or "")
sys.stdout.buffer.write("\n".join(parts).encode("utf-8"))

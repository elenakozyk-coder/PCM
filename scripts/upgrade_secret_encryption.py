"""Default is read-only. Back up DB/key files and stop writers before --apply."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import app.models  # noqa: F401
from app.database.session import SessionLocal
from app.services.secret_rotation import rotate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Re-encrypt legacy values atomically")
    arguments = parser.parse_args()
    try:
        with SessionLocal() as db:
            print(json.dumps({"mode": "apply" if arguments.apply else "read-only", **rotate(db, apply=arguments.apply)}))
    except RuntimeError as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

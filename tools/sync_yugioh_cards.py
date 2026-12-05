#!/usr/bin/env python3
"""Populate the static card database from the decklists in Personal."""

import argparse
from io import BytesIO
import json
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen

from PIL import Image, features


SITE_ROOT = Path(__file__).resolve().parents[1]
DECKLIST_DIRECTORY = SITE_ROOT / "assets/yugioh/decklists"
CARD_DIRECTORY = SITE_ROOT / "assets/yugioh/cards"
API_URL = "https://db.ygoprodeck.com/api/v7/cardinfo.php"
SECTION_MARKERS = {"#main": "main", "#extra": "extra", "!side": "side"}
PASSCODE = re.compile(r"[0-9]{1,8}")
BATCH_SIZE = 25
# This is intentionally conservative for both the metadata and image servers.
REQUEST_INTERVAL = 0.35
TRANSIENT_STATUS = {408, 500, 502, 503, 504}


def parse_ydk(source):
    """Match the browser parser, including normalization and line numbering."""
    sections = {"main": [], "extra": [], "side": []}
    invalid_lines = []
    section = None

    for number, raw_line in enumerate(re.split(r"\r\n|\n|\r", source.removeprefix("\ufeff")), 1):
        line = raw_line.strip(" \t")
        if line in SECTION_MARKERS:
            section = SECTION_MARKERS[line]
        elif line and not line.startswith("#"):
            if section and PASSCODE.fullmatch(line) and int(line) > 0:
                sections[section].append(str(int(line)))
            else:
                invalid_lines.append(number)

    return sections, invalid_lines


def scan_decklists(directory, issues):
    sources = {}
    files = sorted(directory.rglob("*.ydk"))
    for path in files:
        try:
            sections, invalid_lines = parse_ydk(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeError) as error:
            issues.append(f"{path}: {error}")
            continue

        for number in invalid_lines:
            issues.append(f"{path}:{number}: invalid card ID or missing section marker")
        if not any(sections.values()):
            issues.append(f"{path}: no valid card IDs found")
        for ids in sections.values():
            for passcode in ids:
                sources.setdefault(passcode, set()).add(path)
    return files, sources


class CardClient:
    """Bound and pace requests, and stop on an explicit provider rate limit."""

    def __init__(self):
        self.last_request = 0.0
        self.requests = 0
        self.rate_limited = False

    def download(self, url):
        if self.rate_limited:
            raise OSError("requests stopped after provider rate limit")

        for attempt in range(3):
            remaining = REQUEST_INTERVAL - (time.monotonic() - self.last_request)
            if remaining > 0:
                time.sleep(remaining)
            self.last_request = time.monotonic()
            self.requests += 1
            try:
                request = Request(
                    url,
                    headers={"User-Agent": "PersonalDeckViewer/1.0"})

                with urlopen(request, timeout=15) as response:
                    return response.read()
            except HTTPError as error:
                if error.code == 429:
                    self.rate_limited = True
                if error.code not in TRANSIENT_STATUS or attempt == 2:
                    raise
            except (URLError, TimeoutError):
                if attempt == 2:
                    raise
            time.sleep(2 ** attempt)

    def metadata(self, passcodes):
        query = urlencode({"id": ",".join(passcodes)})
        try:
            payload = json.loads(self.download(f"{API_URL}?{query}"))
        except HTTPError as error:
            if error.code != 400:
                raise
            # The API can reject a lookup when it finds no matching card.
            payload = json.loads(error.read())
            if "no card matching" not in str(payload.get("error", "")).lower():
                raise error
            if len(passcodes) == 1:
                return []
            middle = len(passcodes) // 2
            return self.metadata(passcodes[:middle]) + self.metadata(passcodes[middle:])

        cards = payload.get("data") if isinstance(payload, dict) else None
        if not isinstance(cards, list):
            raise ValueError("metadata response has no card list")
        return cards


def save_atomically(destination, contents):
    """Replace the destination only after a complete write in the same directory."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = NamedTemporaryFile(dir=destination.parent, delete=False)
    temporary_path = Path(temporary.name)
    try:
        with temporary:
            temporary.write(contents)
        temporary_path.replace(destination)
    finally:
        temporary_path.unlink(missing_ok=True)


def normalized_id(value):
    passcode = str(value)
    if PASSCODE.fullmatch(passcode) and int(passcode):
        return str(int(passcode))
    return None


def normalize_metadata(card):
    card_type = card["type"]
    frame = card.get("frameType", "")
    if card_type in {"Spell Card", "Trap Card"}:
        category = card_type.split()[0]
    else:
        category = "Monster" if "Monster" in card_type else "Unknown"

    metadata = {
        "name": card["name"],
        "description": card.get("desc", ""),
        "type": card_type,
        "category": category,
        "image": False,
    }
    for field in ("race", "attribute", "scale", "atk", "def"):
        if card.get(field) is not None:
            metadata[field] = card[field]
    if card.get("level") is not None:
        field = "rank" if frame.startswith("xyz") else "level"
        metadata[field] = card["level"]
    if card.get("linkval") is not None:
        metadata["link"] = card["linkval"]
    return metadata


def store_card(database, card):
    if not isinstance(card, dict):
        raise ValueError("expected a card object")
    card_id = normalized_id(card.get("id"))
    if not card_id or not isinstance(card.get("name"), str) or not isinstance(card.get("type"), str):
        raise ValueError("card is missing its ID, name or type")

    images = card.get("card_images") or []
    if not isinstance(images, list) or not all(isinstance(image, dict) for image in images):
        raise ValueError("card has an invalid image list")
    metadata = normalize_metadata(card)
    if images:
        artwork = next((image for image in images if normalized_id(image.get("id")) == card_id), images[0])
        metadata["imageSource"] = artwork.get("image_url")

    # An alias response must not overwrite previously stored canonical metadata.
    database["cards"].setdefault(card_id, metadata)
    for image in images:
        alias = normalized_id(image.get("id"))
        if alias and alias != card_id:
            database["aliases"].setdefault(alias, card_id)


def valid_webp(path):
    if not path.is_file():
        return False
    try:
        with Image.open(path) as image:
            if image.format != "WEBP":
                return False
            image.load()
        return True
    except (OSError, ValueError, Image.DecompressionBombError):
        return False


def download_image(client, card, path):
    source = card.get("imageSource")
    url = urlsplit(source or "")
    if url.scheme != "https" or url.netloc != "images.ygoprodeck.com":
        raise ValueError("no valid full-card image URL in stored metadata")

    with Image.open(BytesIO(client.download(source))) as image:
        # Keep the full card, including its frame, at the provider's resolution.
        contents = BytesIO()
        image.convert("RGB").save(contents, "WEBP", quality=86, method=5)
    save_atomically(path, contents.getvalue())


def load_database(path):
    if not path.exists():
        return {"cards": {}, "aliases": {}}

    database = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(database, dict):
        raise ValueError("the card index must contain a JSON object")
    if not isinstance(database.get("cards"), dict) or not isinstance(database.get("aliases"), dict):
        raise ValueError("the card index requires cards and aliases objects")
    for card_id, card in database["cards"].items():
        if normalized_id(card_id) != card_id or not isinstance(card, dict) or not card.get("name"):
            raise ValueError(f"invalid stored card record: {card_id}")
    for passcode, card_id in database["aliases"].items():
        if (normalized_id(passcode) != passcode or not isinstance(card_id, str)
                or card_id not in database["cards"]):
            raise ValueError(f"invalid stored alias: {passcode}")
    return database


def canonical_id(database, passcode):
    if passcode in database["cards"]:
        return passcode
    return database["aliases"].get(passcode, passcode)


def synchronize(decklists, card_directory, client):
    issues = []
    files, sources = scan_decklists(decklists, issues)
    index_path = card_directory / "index.json"
    database = load_database(index_path)
    original = json.dumps(database, ensure_ascii=False, sort_keys=True)
    starting_cards = len(database["cards"])

    def missing(passcode):
        return canonical_id(database, passcode) not in database["cards"]

    pending = sorted(filter(missing, sources), key=int)
    for start in range(0, len(pending), BATCH_SIZE):
        # A previous batch may have resolved aliases that occurred later.
        batch = [passcode for passcode in pending[start:start + BATCH_SIZE] if missing(passcode)]
        if not batch:
            continue
        try:
            for card in client.metadata(batch):
                try:
                    store_card(database, card)
                except (KeyError, TypeError, ValueError) as error:
                    issues.append(f"Invalid metadata for batch {', '.join(batch)}: {error}")
        except (OSError, ValueError) as error:
            issues.append(f"Metadata request failed for {', '.join(batch)}: {error}")

    card_ids = set()
    for passcode, paths in sources.items():
        if missing(passcode):
            locations = ", ".join(str(path) for path in sorted(paths))
            issues.append(f"Unresolved card ID {passcode}: {locations}")
        else:
            card_ids.add(canonical_id(database, passcode))

    downloaded = 0
    existing = 0
    for card_id in sorted(card_ids, key=int):
        card = database["cards"][card_id]
        path = card_directory / "images" / f"{card_id}.webp"
        if valid_webp(path):
            card["image"] = True
            existing += 1
            continue
        try:
            download_image(client, card, path)
            card["image"] = True
            downloaded += 1
        except (OSError, TypeError, ValueError, Image.DecompressionBombError) as error:
            card["image"] = False
            issues.append(f"Image failed for card {card_id} ({card['name']}): {error}")

    current = json.dumps(database, ensure_ascii=False, sort_keys=True)
    if current != original or not index_path.exists():
        formatted_index = json.dumps(database, ensure_ascii=False, indent=2, sort_keys=True)
        save_atomically(index_path, (formatted_index + "\n").encode("utf-8"))

    for issue in issues:
        print(issue, file=sys.stderr)
    print(
        f"Scanned {len(files)} decklist(s), {len(sources)} unique passcode(s). "
        f"Added {len(database['cards']) - starting_cards} card record(s). "
        f"Downloaded {downloaded} image(s), reused {existing}. "
        f"Made {client.requests} request(s). Reported {len(issues)} issue(s)."
    )
    return bool(issues)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--decklists", type=Path, default=DECKLIST_DIRECTORY)
    parser.add_argument("--cards", type=Path, default=CARD_DIRECTORY)
    arguments = parser.parse_args()
    if not features.check("webp"):
        parser.error("Pillow must be built with WebP support.")

    try:
        return int(synchronize(arguments.decklists, arguments.cards, CardClient()))
    except (OSError, ValueError) as error:
        print(f"Synchronization stopped: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""
Upload all Cambridge 15-21 Reading & Listening diagram/map images to Cloudflare R2
(MEDIA_S3_BUCKET), rewrite imageUrl/imageUrls fields in:
  - apps/next/src/modules/ielts/data/imported_exams.json
  - apps/next/src/modules/ielts/data/imported_listening_exams.json
and verify HTTP 200 + image/* Content-Type for every uploaded URL.
"""

from __future__ import annotations

import concurrent.futures
import json
import os
import re
import time
from pathlib import Path
from urllib.parse import urlparse

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
import requests


def load_env_file(path: Path) -> None:
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip()
        if len(v) >= 2 and ((v[0] == '"' and v[-1] == '"') or (v[0] == "'" and v[-1] == "'")):
            v = v[1:-1]
        if k and v and k not in os.environ:
            os.environ[k] = v


def get_content_type(ext: str) -> str:
    ext = ext.lower()
    if ext in (".jpg", ".jpeg"):
        return "image/jpeg"
    if ext == ".png":
        return "image/png"
    if ext == ".webp":
        return "image/webp"
    if ext == ".gif":
        return "image/gif"
    if ext == ".svg":
        return "image/svg+xml"
    return "image/jpeg"


def parse_exam_meta(exam: dict, skill: str) -> tuple[str, str]:
    text = f"{exam.get('id', '')} {exam.get('collection', '')} {exam.get('title', '')}"
    ed_match = re.search(r"(\d{2})", text)
    test_match = re.search(r"test[_\s-]*(\d+)", text, re.IGNORECASE)
    ed = ed_match.group(1) if ed_match else "unknown"
    test_num = test_match.group(1) if test_match else "unknown"
    return ed, test_num


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    load_env_file(root / ".env.r2")
    load_env_file(root / ".env")

    required_vars = [
        "MEDIA_S3_ENDPOINT",
        "MEDIA_S3_BUCKET",
        "MEDIA_S3_PUBLIC_URL",
        "MEDIA_S3_ACCESS_KEY_ID",
        "MEDIA_S3_SECRET_ACCESS_KEY",
    ]
    missing = [k for k in required_vars if not os.environ.get(k) or os.environ.get(k) == "[SENSITIVE]"]
    if missing:
        raise RuntimeError(f"Missing R2 credentials/config in .env.r2 or .env: {', '.join(missing)}")

    endpoint = os.environ["MEDIA_S3_ENDPOINT"].strip()
    region = os.environ.get("MEDIA_S3_REGION", "auto").strip() or "auto"
    bucket = os.environ["MEDIA_S3_BUCKET"].strip()
    public_url = os.environ["MEDIA_S3_PUBLIC_URL"].strip().rstrip("/")
    access_key = os.environ["MEDIA_S3_ACCESS_KEY_ID"].strip()
    secret_key = os.environ["MEDIA_S3_SECRET_ACCESS_KEY"].strip()

    s3 = boto3.client(
        "s3",
        endpoint_url=endpoint,
        region_name=region,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        config=Config(signature_version="s3v4", retries={"max_attempts": 3, "mode": "standard"}),
    )

    datasets = [
        ("reading", root / "apps" / "next" / "src" / "modules" / "ielts" / "data" / "imported_exams.json"),
        ("listening", root / "apps" / "next" / "src" / "modules" / "ielts" / "data" / "imported_listening_exams.json"),
    ]

    loaded = []
    # Deduplicate source URL -> R2 key so imageUrl and imageUrls[0] share the same uploaded object
    url_to_key: dict[str, tuple[str, str, str]] = {}
    targets: list[tuple[str, dict, str, int | None, str]] = []

    for skill, json_path in datasets:
        exams = json.loads(json_path.read_text(encoding="utf-8"))
        loaded.append((skill, json_path, exams))
        for exam in exams:
            ed, test_num = parse_exam_meta(exam, skill)
            for part in exam.get("parts", []):
                p_num = part.get("partNumber", 0)
                if part.get("imageUrl"):
                    src = part["imageUrl"].strip()
                    if src not in url_to_key:
                        ext = os.path.splitext(urlparse(src).path)[1].lower() or ".jpg"
                        key = f"ielts/images/cambridge-{ed}/{skill}-test-{test_num}-part-{p_num}{ext}"
                        url_to_key[src] = (key, ext, f"{public_url}/{key}")
                    targets.append((skill, part, "imageUrl", None, src))

                for qg in part.get("questionGroups", []):
                    qg_id = re.sub(r"[^a-zA-Z0-9_-]", "_", qg.get("id", "qg"))
                    if qg.get("imageUrls"):
                        for idx, raw_src in enumerate(qg["imageUrls"], start=1):
                            src = raw_src.strip()
                            if src not in url_to_key:
                                ext = os.path.splitext(urlparse(src).path)[1].lower() or ".jpg"
                                key = f"ielts/images/cambridge-{ed}/{skill}-test-{test_num}-{qg_id}-{idx}{ext}"
                                url_to_key[src] = (key, ext, f"{public_url}/{key}")
                            targets.append((skill, qg, "imageUrls", idx - 1, src))
                    if qg.get("imageUrl"):
                        src = qg["imageUrl"].strip()
                        if src not in url_to_key:
                            ext = os.path.splitext(urlparse(src).path)[1].lower() or ".jpg"
                            key = f"ielts/images/cambridge-{ed}/{skill}-test-{test_num}-{qg_id}-1{ext}"
                            url_to_key[src] = (key, ext, f"{public_url}/{key}")
                        targets.append((skill, qg, "imageUrl", None, src))

    print(f"Prepared {len(url_to_key)} unique image assets for upload to R2 bucket '{bucket}'...")

    def upload_one(item: tuple[str, tuple[str, str, str]]) -> tuple[str, str, str]:
        src_url, (key, ext, target_url) = item
        content_type = get_content_type(ext)

        try:
            head = s3.head_object(Bucket=bucket, Key=key)
            if head.get("ContentLength", 0) > 1000 and head.get("ContentType", "").startswith("image/"):
                return src_url, target_url, "skipped"
        except ClientError:
            pass

        if src_url.startswith(public_url):
            raise RuntimeError(f"Source URL already points to R2 but head_object failed for {key}")

        data: bytes | None = None
        last_err: Exception | None = None
        for attempt in range(1, 4):
            try:
                resp = requests.get(
                    src_url,
                    headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"},
                    timeout=30,
                )
                resp.raise_for_status()
                if len(resp.content) <= 1000:
                    raise ValueError(f"Downloaded image too small ({len(resp.content)} bytes)")
                data = resp.content
                break
            except Exception as err:
                last_err = err
                time.sleep(attempt * 1.5)

        if data is None:
            raise RuntimeError(f"Failed downloading {src_url}: {last_err}")

        s3.put_object(
            Bucket=bucket,
            Key=key,
            Body=data,
            ContentType=content_type,
            CacheControl="public, max-age=31536000, immutable",
        )
        return src_url, target_url, f"uploaded ({len(data) // 1024} KB)"

    uploaded_map: dict[str, str] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        for src_url, target_url, status in pool.map(upload_one, url_to_key.items()):
            uploaded_map[src_url] = target_url
            print(f"  [{status}] {target_url}")

    for _skill, obj, field, idx, src_url in targets:
        if field == "imageUrls" and idx is not None:
            obj["imageUrls"][idx] = uploaded_map[src_url]
        else:
            obj[field] = uploaded_map[src_url]

    for skill, json_path, exams in loaded:
        json_path.write_text(json.dumps(exams, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"Updated {json_path} ({skill}).")

    print("\nVerifying HTTP 200 and image/* Content-Type across all R2 image URLs...")
    r2_urls = list(uploaded_map.values())

    def verify_one(url: str) -> None:
        if not url.startswith(public_url):
            raise RuntimeError(f"URL does not start with {public_url}: {url}")
        r = requests.head(url, timeout=20, allow_redirects=True)
        if r.status_code != 200:
            raise RuntimeError(f"HEAD {url} returned HTTP {r.status_code}")
        ct = r.headers.get("Content-Type", "")
        if not ct.startswith("image/"):
            raise RuntimeError(f"HEAD {url} returned invalid Content-Type: {ct}")

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(verify_one, r2_urls))

    print(f"✓ Verified all {len(r2_urls)} R2 image URLs return HTTP 200 with image/* Content-Type.")


if __name__ == "__main__":
    main()

"""Пересборка обложек блога: новые JPEG из корня → лёгкий WebP 1392×752 в public/blog.

Имена существующих обложек сохраняются, поэтому код статей и главной менять не нужно.
"""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "blog"
SIZE = (1392, 752)

MAPPING = {
    "Что можно сделать в нест дев.jpg": "build.webp",
    "Набросок и согласование с заказчиком.jpg": "draft-approval.webp",
    "Коннектеры.jpg": "connectors.webp",
    "Тарифы и лимиты.jpg": "nestdev-hosting.webp",
    "Браузерная проверка.jpg": "check.webp",
    "Базза даныхз и секреты проектов.jpg": "own-cloud.webp",
    "Публикация и домен.jpg": "publish.webp",
}

for source_name, target_name in MAPPING.items():
    source = ROOT / source_name
    if not source.exists():
        print(f"нет файла: {source_name}")
        continue
    with Image.open(source) as image:
        # Новые картинки — 16:9 (1672×941), обложки в вёрстке — 1392×752. Масштабируем по ширине
        # и слегка подрезаем по высоте: растягивать на 4% нельзя, это видно на кругах и лицах.
        wide = image.convert("RGB").resize((SIZE[0], round(image.height * SIZE[0] / image.width)), Image.LANCZOS)
        top = max(0, (wide.height - SIZE[1]) // 2)
        prepared = wide.crop((0, top, SIZE[0], top + SIZE[1]))
        target = OUT / target_name
        # 72 — граница, на которой градиенты и тонкие линии ещё не «плывут»: файл выходит
        # около 65–75 КБ вместо 540–650 КБ исходного JPEG.
        prepared.save(target, "WEBP", quality=72, method=6)
    before = source.stat().st_size
    after = target.stat().st_size
    print(f"{target_name}: {before // 1024} KB → {after // 1024} KB ({after * 100 // before}%)")

"""Exercise the real HEIC decoder without requiring an encoder."""
import importlib.util
import sys

from reelengine.compose_util import open_image


def test_heic_opens(tmp_path, heic_sample):
    p = tmp_path / "photo.heic"
    p.write_bytes(heic_sample)
    im = open_image(p)
    assert im.mode == "RGBA" and im.size == (64, 48)
    r, g, b, a = im.getpixel((32, 24))
    assert abs(r - 200) < 20 and g < 60 and b < 70 and a == 255
    if importlib.util.find_spec("pi_heif") is not None:
        assert "pi_heif" in sys.modules and "pillow_heif" not in sys.modules

# Reel Editor icons

`icon.svg` is the original coral play mark. Run the following in a virtual environment to rebuild the Linux PNG, Windows ICO and macOS ICNS. The macOS plate has extra space around the edge.

```sh
python -m pip install pillow==13.0.0 resvg-py==0.5.0
python packaging/icons/build_icons.py
```

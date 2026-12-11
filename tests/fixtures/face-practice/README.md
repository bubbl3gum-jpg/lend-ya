# Fictional sample-card portraits

These six test images are independent Blender renders of two fictional characters. Character A appears on the sample card, in a frontal selfie with a different camera angle and light, and shifted and turned in both directions. Character B has a different head shape, eyes, jaw, synthetic beard and glasses. Its second view provides an additional same-character control. The browser regression composes the card and live view from these files.

The generator uses polygon geometry, procedural pigments and studio lighting. It has no portrait photographs, scans of people, identity documents, names or identifiers as inputs. Keep these files in the test suite. They must never supply camera frames to the live application.

## Sources

The hm08 body mesh and the older character shape are published under CC0 1.0 by the MakeHuman project. The asset headers credit Data Collection AB, Joel Palmius and Jonas Hauquier. The morph also credits original author Manuel Bastioni. Both source hashes are checked before rendering. [Mesh](https://github.com/makehumancommunity/makehuman/blob/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/3dobjs/base.obj) · [Character morph](https://github.com/makehumancommunity/makehuman/blob/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/targets/macrodetails/asian-male-old.target) · [Asset license](https://github.com/makehumancommunity/makehuman/blob/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/LICENSE.ASSETS.md)

## Reproduction

The browser tests use the checked-in images directly. To regenerate them from the repository root, install Blender (tested with 4.3.2 on Linux) and run:

```sh
assets=.test-artifacts/face-assets
mkdir -p "$assets"
source_url=https://raw.githubusercontent.com/makehumancommunity/makehuman/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data
curl -fsSL "$source_url/3dobjs/base.obj" -o "$assets/base.obj"
curl -fsSL "$source_url/targets/macrodetails/asian-male-old.target" -o "$assets/older.target"
blender -b -t 5 --python-exit-code 1 --python tests/fixtures/face-practice/render.py -- "$assets"
```

To check the same model weights with OpenCV’s reference API, run:

```sh
npm run practice:prepare
python3 -m venv .test-artifacts/fixture-python
.test-artifacts/fixture-python/bin/pip install opencv-python-headless==4.11.0.86
.test-artifacts/fixture-python/bin/python tests/fixtures/face-practice/verify.py public/practice-face/assets
```

All six renders produced one detected face on Linux with OpenCV 4.11. Against A’s card, A’s frontal selfie and two movement frames scored 0.968, 0.947 and 0.950. B’s frontal and selfie frames scored 0.320 and 0.351. Comparing B’s two renders scored 0.984. The movement frames placed the face at 30% and 70% of the frame width.

These pairs exercise deterministic software paths. Earlier fictional alternatives scored above the same published 0.363 threshold, and downsampling one mismatched pair to 96 pixels before upscaling changed its result. Fixture success does not measure human accuracy, resistance to presentation attacks, or the reliability of a real camera or identity check.

"""Validate the generated images against OpenCV's upstream YuNet/SFace APIs."""
import argparse
from pathlib import Path

import cv2

parser = argparse.ArgumentParser()
parser.add_argument("model_dir", type=Path, help="Directory containing detector.onnx and recognizer.onnx")
args = parser.parse_args()
detector = cv2.FaceDetectorYN_create(str(args.model_dir / "detector.onnx"), "", (640, 640), 0.88)
recognizer = cv2.FaceRecognizerSF_create(str(args.model_dir / "recognizer.onnx"), "")
features = {}
centers = {}
for name in ("a-front", "a-selfie", "a-left", "a-right", "b-front", "b-selfie"):
    image = cv2.imread(str(Path(__file__).with_name(name + ".png")))
    if image is None or image.shape != (320, 320, 3):
        raise ValueError(f"{name}: expected a 320 by 320 BGR image")
    image = cv2.resize(image, (640, 640))
    _, faces = detector.detect(image)
    if faces is None or len(faces) != 1:
        raise ValueError(f"{name}: expected one detected face")
    row = faces[0]
    centers[name] = (row[0] + row[2] / 2) / image.shape[1]
    features[name] = recognizer.feature(recognizer.alignCrop(image, row))
    similarity = recognizer.match(features["a-front"], features[name], cv2.FaceRecognizerSF_FR_COSINE)
    print(f"{name:8} detection={row[-1]:.4f} center-x={centers[name]:.3f} cosine={similarity:.4f}")
    # Upstream SFace's published LFW cosine threshold. This is a fixture smoke test.
    if (similarity >= 0.363) != name.startswith("a-"):
        raise ValueError(f"{name}: unexpected comparison result")

same_b = recognizer.match(features["b-front"], features["b-selfie"], cv2.FaceRecognizerSF_FR_COSINE)
print(f"b-front compared with b-selfie: cosine={same_b:.4f}")
if same_b < 0.363:
    raise ValueError("Second character did not match an independent render")
if not (centers["a-left"] + 0.14 < centers["a-selfie"] < centers["a-right"] - 0.14):
    raise ValueError("The directional render did not measurably shift the face")

# Browser-local practice models

Run `npm ci` and `npm run practice:prepare` in the checkout before starting the optional professor exercise. Preparation downloads the two public models once and copies the locked ONNX Runtime Web WASM build into an ignored local directory. It verifies the exact byte count and SHA-256 on every preparation, including cached files. A pinned mirror can supply the same verified bytes when Git LFS delivery is unavailable. No camera input exists during setup.

| Model | License | Exact published asset | SHA-256 |
| --- | --- | --- | --- |
| [YuNet](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet) | MIT | face_detection_yunet_2023mar.onnx | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` |
| [SFace](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_recognition_sface) | Apache 2.0 | face_recognition_sface_2021dec.onnx | `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79` |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime/tree/v1.24.3/js/web) | MIT | onnxruntime-web@1.24.3, single-threaded WASM | npm lockfile integrity |

The loopback browser worker loads its JavaScript, WASM and both models from the app origin. It receives square unmirrored image crops from the opted-in exercise, one for each distinct portrait. YuNet locates faces and five landmarks. A crop with zero or multiple detections needs a retake. The worker aligns the landmarks to SFace's 112 × 112 RGB template, calculates embeddings and compares them pairwise using the OpenCV example cosine cutoff of 0.363. A positive practice result requires agreement among the separately captured sample-card portrait, the person’s face and the portrait on the held card. The sample-card marker check runs separately.

The movement exercise checks that both frames contain the same recognizable face, initially near the center, which shifts at least 12% of the image width in the direction prompted. Camera motion or moving a photograph can produce that signal. Real document authenticity, spoof resistance and population-specific accuracy require separate evaluation. The cutoff is a published benchmark operating point and has no authority over accounts or bookings.

Only a short outcome reaches the UI. Terminating the worker releases its JS and WASM memory on completion, cancellation, timeout or failure. The app writes no captures or embeddings to storage. The local test uses a loopback server and fictional Blender renders. Install Chromium with `npx playwright install chromium`, then run `npm run test:practice-model`. A system Chromium can be selected through `CHROMIUM_PATH`. These tests exercise real model inference over rendered inputs. They do not measure webcam quality, document authenticity or real-world verification accuracy.

# On-device face comparison models

Run `npm ci` and `npm run face:prepare` in the checkout before starting face comparison. Preparation downloads the two public models once and copies the locked ONNX Runtime Web WASM build into an ignored local directory. It verifies the exact byte count and SHA-256 on every preparation, including cached files. A pinned mirror can supply the same verified bytes when Git LFS delivery is unavailable. No camera input exists during setup.

| Model | License | Exact published asset | SHA-256 |
| --- | --- | --- | --- |
| [YuNet](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet) | MIT | face_detection_yunet_2023mar.onnx | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` |
| [SFace](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_recognition_sface) | Apache 2.0 | face_recognition_sface_2021dec.onnx | `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79` |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime/tree/v1.24.3/js/web) | MIT | onnxruntime-web@1.24.3, single-threaded WASM | npm lockfile integrity |

After camera consent, a preview worker loads only the YuNet detector from the app origin. It checks the printed portrait, the selfie position or the shift from the starting pose. A separate layout check tracks the held ID. The browser samples at most one pending detection at a time and transfers only the relevant crops to the local worker. The worker clears its inputs and returns a positioning hint. Hiding the tab, leaving the camera or starting a capture stops preview inference. If live guidance is unavailable, the user can still attempt a capture. No hint can submit a photo, pass a challenge or change account status.

A manual shot and the automatic one-second shutter use the same checks. The browser preserves native detail in the 4∶3 frame up to 1920 × 1440. It keeps the original guides for document layout. For the smaller printed portrait, it includes an extra 14 reference pixels on each edge in the 800 × 600 preview coordinates. This crop stays separate from the live face. A detector-only worker checks this exact selfie before movement. If the portrait is missing, clipped or ambiguous, the user can reposition the card and retry the selfie without retaking the close-up. Neither automatic nor manual capture can bypass the comparison.

Each explicit capture or comparison that requires recognition uses a separate, disposable worker. It loads its JavaScript, WASM and both models from the app origin. It receives square unmirrored image crops from the camera, one for each distinct portrait. YuNet locates faces and five landmarks. A crop with zero or multiple detections needs a retake. The worker aligns the landmarks to SFace's 112 × 112 RGB template, calculates embeddings and compares them pairwise using the OpenCV example cosine cutoff of 0.363. A positive similarity result requires agreement among the separately captured ID portrait, the person’s face and the portrait on the held card. The detector examines the entire upright document with aspect ratio preserved. A separate check compares coarse brightness and texture in the two document guides. These heuristics cannot authenticate the ID, determine its type or prove the exact same physical object was used.

The movement check requires that both frames contain the same recognizable face, initially near the center, which shifts at least 12% of the image width in the direction prompted. Camera motion or moving a photograph can produce that signal. Real document authenticity, spoof resistance and population-specific accuracy require separate evaluation. The cutoff is a published benchmark operating point and has no authority over accounts or bookings.

## Interpreting a retake

Expand **What was checked** after comparison. The movement result describes the prompt only. The three other rows use the ID close-up (A), the face in the front-facing selfie (B), and the portrait on the held ID in that same selfie (C).

| Result | A with B | A with C | B with C |
| --- | --- | --- | --- |
| `similar` | Similar | Similar | Similar |
| `different` | Inconclusive | Not compared | Not compared |
| `held-id` | Similar | Inconclusive | Similar |
| `held-selfie` | Similar | Similar | Inconclusive |
| `held-both` | Similar | Inconclusive | Inconclusive |

The older `different-held` outcome lacked separate results for the last two rows of the on-screen comparison. An inconclusive result cannot establish that a person switched cards. A framing or detection failure can stop the process before any pair has been evaluated. A model loading failure gives no comparison result.

For a test report, record the browser and device model, document orientation, stage reached, outcome labels and whether a retake worked. Omit screenshots with personal information, raw photos, identifiers and model features. Track capture failures, inconclusive comparisons and completion separately. Measuring false matches and false rejections requires independently labelled positive and negative examples under approved testing conditions.

Only a short outcome reaches the UI. Terminating the worker releases its JS and WASM memory on completion, cancellation, timeout or failure. The app writes no captures or embeddings to storage. The local test uses a loopback server and fictional Blender renders. Install Chromium with `npx playwright install chromium`, then run `npm run test:practice-model`. A system Chromium can be selected through `CHROMIUM_PATH`. These tests exercise real model inference over rendered inputs. They do not measure webcam quality, document authenticity or real-world verification accuracy.

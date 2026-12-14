> Historical review. This workflow was retired. Use [the current camera walkthrough](../identity-email/README.md) on this branch.

# Live camera and held-card review

Stephen's first review asks whether the person can show a card, keep it beside their face in the selfie and respond to a new camera prompt. A useful retake says which capture or action to repeat. The person can also cancel and release the camera.

## Try the first review

From the professor demo checkout on your Mac, stop the launcher with Control-C. For a first checkout of the review branch, run:

```sh
cd ~/lend-ya-professor-demo
git fetch origin feature/stephen/local-face-practice
git switch -c feature/stephen/local-face-practice FETCH_HEAD
npm ci
npm run db:generate
npm run practice:prepare
```

If the local branch already exists, use `git switch feature/stephen/local-face-practice` and `git pull --ff-only origin feature/stephen/local-face-practice` instead of creating it again. The preparation command needs an internet connection once to fetch the two public models. It checks their digests and prepares about 49 MiB of assets served from the app itself. Repeat the **exact resume command printed by your original professor launcher** with the same local PostgreSQL container. For a new, disposable workspace, run `npm run demo:professor`. Open the localhost address the launcher prints. [PostgreSQL setup and ordinary sign-in](../professor-desktop-demo.md)

1. In one browser tab, sign in as the ordinary owner or renter. Open **ID photo practice & trust → Try sample portrait comparison**.
2. Print the blank SAMPLE template or photograph it on a phone and open that photo full-screen in landscape. Place a printed practice portrait of the consenting volunteer over the **left square**. Keep the QR and bottom strip visible. Use a practice portrait with no actual ID, name, number or address. Each new attempt issues a new template.
3. Read the consent text. Open the card camera and photograph the assembled card inside its guide. For the selfie, hold that same card beside your face. Align your own face in the left guide and the card in the right guide.
4. Start the movement challenge from the center, follow the direction shown in the preview, then capture with the card still in view. Compare the portraits. Repeat just the indicated capture if it fails, or exit at any point. Permission denial or camera interruption allows retry. Finishing or exiting clears the app's captures. A phone photo of the blank template and any printed sheet stay under the tester's control.

[Camera prompt in the running app with fictional test images](../review/sample-card-movement.png) · [Model sources, licenses and processing](PRACTICE_MODEL.md)

## What a genuine verification must establish

| Evidence needed for the real account decision | First review |
| --- | --- |
| The document is a supported, genuine Taiwan National ID or ARC of a known version. | A clearly marked practice card exercises capture and alignment. Only an approved authenticity check could establish the document's validity. |
| The person who responds to the fresh challenge is the person in the selfie and the portrait on the document. | Compare the card portrait, the portrait visible on the held card, and the face beside it as separate image regions. Check the person's movement against the prompt in the same camera session. A movement demonstration has no measured anti-spoofing performance. |
| That same document is visible **beside the person's face** in the accepted frame. | Require the held card and a readable portrait. Missing card, a changed card, an unclear face or interrupted camera requires a new capture or challenge. |
| An authorized verifier established all required outcomes for this account and attempt. | No sample result promotes an account. A production integration would require the existing contract's server-validated, signed, session- and attempt-bound outcome and replay protection before the application could record a verification. |

For production evaluation, ask a provider to demonstrate all four requirements in one documented flow, including a negative case with the card omitted. A separate document photo and successful face-only liveness video do not demonstrate the held-card requirement. Confirm the specific Taiwan card versions, who evaluates the held-card frame, what the sandbox simulates and how the verifier handles glare, camera interruptions and accessibility. Record how evidence is processed and deleted under the approved terms before collecting any real documents. The original governance and documentary requirements are in [Identity assurance contract](batch13c/CONTRACT_AND_SECURITY.md) and [document compatibility and operations](batch13c/PRIVACY_DOCUMENTS_AND_OPERATIONS.md).


## Provider evidence for the next decision

Jumio Workflow 3 describes document validity, liveness and comparison to a document portrait. Entrust/Onfido documents a motion report with face comparison, challenge and spoof-detection results. The reviewed public materials did not establish a single workflow that both authenticates all intended Taiwan National ID and ARC variants and requires the **same card beside the face**. No vendor account, external sandbox or real document was used. Provider selection remains open. [Jumio workflows](https://github.com/Jumio/documentation/blob/44d401ad25f20685c9eb35ad5acbd916425148cd/docs/Integrate/V3/workflowDescriptions.md) · [Entrust/Onfido motion report](https://github.com/onfido/onfido-openapi-spec/blob/2988a711ac66afd9249e417683b25c411d9fc131/schemas/reports/facial_similarity_motion_breakdown.yaml)


## What the first review establishes

The app compares images using OpenCV YuNet for face detection and alignment and SFace for one-to-one portrait similarity. It uses the same device and a fresh prompt. It can observe that a marked card appears beside a face in the frame. A moving photograph, camera motion or a screen can produce that signal. A human hand, valid government-issued document and proof that a live person is present are outside this evidence. During fixture development, different fictional faces crossed the model's example match threshold under some conditions, including a low-resolution resample. A positive result cannot establish identity. [Fixture generation and measurements](../../tests/fixtures/face-practice/README.md)

## Revision and checks

The candidate starts at professor-demo `1236ad045b8a152de3abb9b5923ddfad3a4f3a96`. The new matcher core is `eedc118c99110000f24912a1f25f3c61fc29d75d`. Codex implemented it here using the published OpenCV models. Its Git author field inherited the checkout's Eugene configuration. Eugene's separate implementation could not be located. The historical scripted source at `13b1143` remains confined to its development gate.

Checks used Linux, Node 24, PostgreSQL 17, Chromium, dedicated test databases and generated fictional faces. On this host browser tests used `MRT_BROWSER_PATH=/usr/bin/chromium`; the standalone model test used `CHROMIUM_PATH=/usr/bin/chromium`.

| Check | Outcome |
| --- | --- |
| `npm ci`, `npm run db:generate`, `npm run practice:prepare` | Clean install and Prisma generation succeeded. Downloaded and validated both model files by published SHA-256. Repeated preparation also passed. |
| `npm run typecheck`, `npm run lint`, `npm run build:verify`, `npm run test:unit` | Passed, including 239 unit tests and production compilation. Two earlier type checks caught undeclared injected test globals; their typings were corrected. |
| `npm run test:practice-model` | Nine compiled-browser scenarios with real on-device inference passed twice. Tested match, wrong person, switched or absent portrait, multiple faces, both movement directions, wrong direction and stationary input. An initial invocation lacked permission to start Chromium; no checks ran in it. |
| `node_modules/.bin/tsx --test tests/portrait-workspace.test.ts` and `node_modules/.bin/tsx --test tests/professor-workspace.test.ts` | 2/2 in each suite. Owned professor runtime, production/foreign-role refusals, participant account boundaries and ordinary listing publication/edit passed. |
| `node_modules/.bin/tsx --test tests/practice-sample-card.test.ts tests/practice-camera-frames.test.ts` | Both case groups passed separately in Chromium. Matched the current two-frame marker and outside stripe, rejected substitutions, and checked source/preview crop alignment in portrait and landscape. |
| `npm run test:identity` | 2/2 on a fresh database with the committed UI. First run during source edits passed the ordinary photo flow and recorded a hydration error in the older synthetic-flow test. Kept the browser assertion and reran both. |
| `npm run test:local-face-practice` | The signed-in browser suite passed with Webpack and again after a clean install using the default Turbopack launcher configuration (1/1, 30.6 seconds, owned run fbc30c23ac32ac2ee5c230cf). Both used generated camera frames, real models and restricted DB principals. It checked missing card, denied or interrupted camera, unavailable model, stationary/wrong movement at the model level, differing faces, successful review, unchanged verification and absence of observed biometric uploads/storage writes. Earlier instrumentation caught a deferred font request, buffered/transparent virtual-camera frames and loss of detail when sampling the test video. The final assertion compares native-resolution pixels. A separate attempt overlapped dependency reinstallation and stopped before browser checks. |
| `npm run demo:professor` | The actual launcher and worker started. An ordinary renter signed in and saw both identity practice entries at the printed origin. |

The MacBook webcam, Android, reflections from a phone screen, autofocus on a printed card, accessibility on hardware, real document authenticity and production liveness remain untested. No real identity document, external verification result or real account promotion was used.

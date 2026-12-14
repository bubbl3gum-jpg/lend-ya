> Historical review. This workflow was retired. Use [the current camera walkthrough](../identity-email/README.md) on this branch.

# Account photo practice and production feasibility

Sign in with an ordinary account. Open the account menu and choose **ID photo practice & trust → Start photo practice**. The same page is linked from Account Settings at `/account/verification`. Write SAMPLE on a card. Photograph it, then take a fresh selfie holding the same card beside your face. Review the two images together and retake either one. **Complete practice** discards the photos. Exiting the activity or leaving the page discards them too.

The app requests video only while a camera is open. Capture creates temporary JPEG object URLs in browser memory. On retake, the old image URL is revoked. The activity has no upload, analytics, local storage, public profile or booking evidence writer. The result records no biometric decision, identity badge or borrowing eligibility.

The professor's owned local workspace also offers a separate, opt-in sample-card comparison. It uses real on-device portrait analysis and a movement prompt, then clears the captures without changing account trust. [Setup, acceptance cases and limits](HELD_CARD_REVIEW.md)

## Existing face-match source

The development simulation originated in `feature/identity-assurance-foundation-batch-13c` at `13b114330535c0ba8a9066230dba29d9a8f23666` and is already in this candidate. Git records the author as Stephen Lee. The published branch tip `a7286ab0ba6958504d580723bb5051789b49e6f8` adds closeout documentation. From the separate gated **Identity assurance simulation** link, `IdentityWorkspace` sends a closed `ADVANCE` command to `/api/dev/identity`. The handler checks the owned development database and current session, then calls `SyntheticIdentityStore.apply`. At its `MATCH` step, the fixture scenario determines success or retry. A successful synthetic state has `realEligibility: false`. No photo bytes take this path. The existing unit tests exercise both scripted outcomes.

The December 11 recheck compared all 82 published branch heads and the available pull-request head against the earlier search. The only new branch was the professor demo itself. PR searches for eKYC, face match, liveness and biometric work yielded no matching PRs. The professor launcher leaves the separate 13C developer simulation disabled. If a separate face matcher belongs to Eugene’s unpublished work or another repository, its repository URL and branch or commit are needed to review that implementation.

## Feasibility of genuine verification

| Question | Trained human review | Verification provider |
| --- | --- | --- |
| One-to-one portrait comparison | A reviewer compares the submitted face against the portrait on the presented document. Lighting, age differences and bias affect reliability. A second review can handle ambiguous cases. | A service could compare two portraits and return a calibrated score or decision. Taiwan-specific validation would need to measure false accepts and false rejects on representative captures, with an appeal path. |
| Document authenticity | A reviewer can examine the correct document version, layout and visible security features. A single photograph cannot establish features that require motion, special lighting or authoritative issuer data. | A provider could apply version-specific checks and, where authorized and available, corroborate issuance. Confirm supported Taiwan National ID and ARC versions and what each check actually establishes. |
| Liveness | A trained reviewer could observe a fresh session with a challenge. Two still photographs alone cannot establish liveness. | A provider could offer tested anti-spoofing and challenge mechanisms with replay protection. Require evidence of performance against relevant presentation attacks, including accessibility limitations. |

A production decision would also need a lawful basis, participant notice, approved access and retention controls, independent review of provider handling, and a documented human escalation path. No provider was selected or integrated for this exercise.

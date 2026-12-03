# 08A inspection foundations

Item Studio stores optional owner-authored function entries in the existing draft data and copies them into each new confirmed version. Legacy rows retain their original shape. An absent entry or an unknown or untested observation establishes no test result. Each observation describes the owner's report about a specific function. Existing accessories, pre-existing defect text, guided photos, owner attribution and confirmation history use the existing storage and access rules.

The existing camera, tools and camping guidance is pinned by category and checklist version. General guidance describes visual documentation and prompts the owner to supply applicable checks. Central coordination should review additional category content and any controlled defect taxonomy before adoption.

## Charter review

The supplied notes for §§03 and 09 place the risk of omitted inspection criteria on the owner unless convincing evidence establishes renter responsibility. Ordinary wear, pre-existing damage and inherent mechanical failure alone do not establish renter liability. Reviewers assess hidden defects and safety defects separately. Item Studio records the owner's observations for human review.

At pickup, both participants inspect and confirm condition. The future pickup integration must lock the confirmed pickup checklist so the return integration can reuse that exact checklist alongside fresh, independent condition records and guided photos. Q100 requires append-only submitted evidence. Preserve each original and its author when adding later observations. The MVP requires no video.

The audit requires the exact agreed item-documentation version to survive subsequent listing edits. The supplied charter notes leave version selection after a pre-acceptance edit unspecified. Booking-finance and central coordination should resolve that choice before integrating 08A.

## Proposed reference for coordination

```ts
type ItemDocumentationVersionReference = Readonly<{
  listingId: number;
  ownerId: number;
  versionId: string;
}>;
```

Resolve the tuple server-side to the exact immutable confirmed version and verify its listing and owner. The version identifies its revision, category, pinned checklist, owner declarations and original photo references. Preserve past versions across edits. A missing reference on a historical booking stays missing. Version confirmation supplies owner attribution and a confirmation timestamp. A renter acknowledgement or owner acceptance is a distinct action with its own actor, timestamp and exact reviewed version.

Booking-finance owns any future intake and acceptance binding. Central coordination should reserve the reference and acknowledgement interface, confirm that both participants see all facts covered by an acknowledgement, and review compatibility with the pre-existing owned-development designation flow. The designation selector omits versions carrying the new function field, and the existing agreement projection retains its original input schema. Pickup and return owners should consume the bound reference as historical context and retain separate, actor-attributed observations and photo provenance from each phase. The accepted version cannot replace a fresh condition record or establish custody. Evidence-revision owners coordinate any future trigger independently.

The existing protected photo and condition paths stay in place. No migration is needed for the optional owner-authored fields. The proposed reference is for review and adds no lifecycle call sites.

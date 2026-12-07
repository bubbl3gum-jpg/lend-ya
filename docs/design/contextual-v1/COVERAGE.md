# Page and state coverage

The pinned application has 59 page routes. The candidate retains these routes. Brackets denote existing route parameters. A shared body component applies to each route listed in its row. Browser verification and outstanding checks are recorded separately in [the ledger](VERIFICATION.md).

| Routes | Implemented presentation and availability |
| --- | --- |
| `/`, `/catalogue` | Featured eligible listing with its actual image, direct discovery action, category filters and current listings. Invalid or empty categories use the existing discovery projection. |
| `/listings`, `/listings/[id]` | Filters beside results, image-first item detail with the request form and terms beside it. Listing eligibility, MRT choices, two-step quotation and reports use the existing controls. |
| `/listings/new`, `/listings/[id]/edit` | Focused editor with preparation or current listing context. Creation groups item details, rental terms and media. Suspended owners and restricted listings retain their existing messages. |
| `/login`, `/register` | Compact authentication form with a way back to the marketplace. Real authentication and server validation. |
| `/dashboard`, `/bookings/[id]` | Borrowing, lending and role-specific histories, listing/account context. Booking title, factual milestones, current participant task and rental details. See the state table below. |
| `/messages`, `/messages/[id]` | Inbox and focused conversation with separate participant safety controls. Chat enrollment, held messages, report handling and contact restrictions remain conditional. |
| `/profile/[userId]`, `/account`, `/account/activity`, `/account/verification`, `/account/identity` | Public name, membership and rental track record, account section navigation, editable name, activity and security context. Score absence, unavailable settings and development identity gate retain their actual meanings. |
| `/customer-service`, `/customer-service/tickets`, `/customer-service/tickets/new`, `/customer-service/tickets/[id]`, `/customer-service/tickets/[id]/channel` | Help by task, pilot ticket content beside help/navigation. Ticket mutations and private channel stay behind the existing access checks. |
| `/admin`, `/admin/workbench` | Separate operational navigation and investigative workspaces. Overview prioritizes records requiring attention, followed by counts and platform activity. |
| `/admin/users`, `/admin/users/[id]`, `/admin/listings`, `/admin/listings/[id]`, `/admin/bookings`, `/admin/bookings/[id]` | Shared authenticated directories, record panels, badges and detail fields; original searches, pagination, actions and subject-level data remain in their existing components. |
| `/admin/disputes`, `/admin/disputes/[id]`, `/admin/disputes/[id]/history`, `/admin/reports`, `/admin/reports/[id]`, `/admin/reports/[id]/history`, `/admin/audit-logs`, `/admin/case-audit/[id]` | Case queue filters in a disclosure. Dispute agreement and original evidence side by side, separate revision and decision panels, attributable history. Founder restrictions continue at the server. |
| `/admin/chat`, `/admin/chat/[id]`, `/admin/support` | Shared operational shell, queues and case panels for existing moderation and bounded support reads. Confidential details remain scoped. |
| `/admin/locations`, `/admin/locations/lab`, `/admin/settings`, `/admin/account-security`, `/admin/security`, `/admin/announcements`, `/admin/ai-case-brief` | Shared operational shell and task panels. Location lab, passkeys, settings edits, announcements and AI previews retain their original capability and environment gates. |
| `/dev/announcements`, `/dev/condition-cases`, `/dev/inspection`, `/dev/item-documentation`, `/dev/item-studio`, `/dev/recovery-room`, `/dev/staff-listing-inspection`, `/dev/support-agent`, `/dev/support-companion`, `/dev/support-requester`, `/dev/vision-prototype` | Explicit development shell, scoped workspaces, responsive panels and original read, rehearsal or owned-development gates. Specialized pilot controls retain their own components. Individual pilot scenarios are outstanding for visual review. |
| Launcher Admin control panel (local window) | Session and source information, workspace controls beside the rental monitor, persisted events and browser-observed attempts, local report capture and explicit cleanup. |

## Booking states

| Persisted situation | Participant view |
| --- | --- |
| Request pending | Owner can explicitly accept. Renter waits. Rejection and cancellation are secondary actions. |
| Confirmed, unprepared | Owner captures the required camera photo, adds optional photos and records the condition. Renter sees who is preparing pickup. |
| Prepared, pickup outstanding | Both can review the original photo. Check-in, allowed location recovery, QR display/scan and explicit borrower receipt use the existing actor and challenge checks. |
| In use, return outstanding | Renter can prepare a return. Physical custody continues until verified receipt; dispute state can coexist with this obligation. |
| Return submitted | Renter can display the return QR and waits for receipt. Owner verifies and explicitly receives the item. |
| Returned, inspection outstanding | Owner compares the item with saved evidence and records the inspection. A concern keeps the case and supporting evidence accessible. |
| Disputed, completed, cancelled or administratively closed | Current case, applicable return actions, participant-visible decision and historical records remain separate. Reviews retain their original completion checks. |

Milestones use recorded preparation, pickup, physical return and inspection facts. Unrecorded milestones are labelled accordingly for assistive technology. Existing status polling refreshes the route when server facts change. Native disclosures and local component state keep draft entry on the same page. Transport failures display inline and preserve the current operation for retry. No schema, enrollment or execution privileges changed.

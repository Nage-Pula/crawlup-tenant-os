# Record deletion and mistake correction

One service, `backend/src/modules/purge/purge.service.js`, used by the host app (owner only, own account only) and by the platform admin (any subscription, one record at a time). Every delete is one transaction, takes the tenancy lock first, writes its audit row inside the same transaction, and removes stored files after the commit.

## How the ledger stays right
Balances are never stored: due = charges minus allocations, credit = payment minus its allocations. Deleting a payment removes it with its allocations and reversal row, then `ledger.settleCredit` re-applies credit. Deleting a charge or a bill frees the allocations on it first, so the money becomes advance credit instead of vanishing.

## Host routes (owner only, staff get 403, another account's id is a 404)
| Route | What goes |
|---|---|
| `DELETE /payments/:paymentId` | payment, allocations, reversal row, linked claim; refused (409) if an advance refund already used its credit, or a deposit would go negative |
| `DELETE /payment-submissions/:submissionId` | the claim; an approved one takes its payment with it |
| `DELETE /ledger/charges/:chargeId` | an opening balance. Rent/extra charges inside the generated range are refused (409: they would be regenerated). Utility charges: delete the bill |
| `DELETE /utility-bills/:utilityBillId` | bill, its tenant charges (payments on them become credit), meter reading, file |
| `DELETE /tenancies/:tenancyId` | the tenancy and its money, tickets, extras, occupants, pay links; bed set back to vacant; tenant stays |
| `DELETE /tenants/:tenantId` | all tenancies as above, bot session, room feed rows, tickets, ID file, and the tenant login |
| `DELETE /requests/:requestId` | ticket and messages |
| `DELETE /properties/:id`, `/floors/:id`, `/rooms/:id`, `/beds/:id` with `?cascade=true` | the structure plus every tenancy inside it. Without `cascade` the old 409 (tenancy history) stands |
| `GET .../delete-preview` | counts for the confirmation window (tenant, tenancy, property, floor, room, bed) |

Body (all optional): `{ "reason": "text up to 200", "cascade": true }`. Nothing else is accepted.

## Platform routes (platform admin token, reason of 5 to 200 characters required)
`GET /platform/accounts/:accountId/records?tab=properties|units|tenants|payments|bills|tickets&q=&limit=&before=` and
`DELETE /platform/accounts/:accountId/{properties|units|beds|tenants|payments|bills|tickets}/:id`.
Each delete writes `platform.record_deleted` to `platform_audit` with the account public id, entity type and id and a numbers-only snapshot (no names, phones or emails). A record of another subscription is a 404. Platform deletes always cascade.

## Audit actions (activity_log)
`payment.deleted_by_owner`, `payment_submission.deleted_by_owner`, `rent_charge.deleted_by_owner`, `utility_bill.deleted_by_owner`, `tenant.deleted_by_owner`, `tenancy.deleted_by_owner`, `tenant_request.deleted_by_owner`, and for a cascade delete of a structure `property.delete`, `floor.delete`, `room.delete` or `bed.delete`.

## Tenant name guard
A new or changed tenant name made only of digits and phone punctuation is refused (400) and warned in the form. An existing bad name can be saved unchanged, edited or deleted.

## Gate
`backend/tests/record_deletion_and_isolation.test.js` is in `.github/workflows/deploy.yml`.

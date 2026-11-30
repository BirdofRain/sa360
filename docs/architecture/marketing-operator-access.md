# Marketing operator access

Contract: `marketing_operator_access_v1`.

A marketing operator is one explicit `StaffPermission` row, `marketing_operator`, on an existing Google staff principal. It is not a new role table and it is not added to the Administrator, Manager, or Operations invitation bundles.

## Permission matrix

| Capability | marketing_operator | admin_coc | team_manager / team_operations | SA360_OBSERVER | Shared-password admin |
| --- | --- | --- | --- | --- | --- |
| View authorized marketing funnels | yes | yes | no | no | yes |
| Manage funnel drafts | yes | yes | no | no | yes |
| Edit landing content | yes | yes | no | no | yes |
| Edit scheduling URLs | yes | yes | no | no | yes |
| Preview | yes | yes | no | no | yes |
| Duplicate | yes | yes | no | no | yes |
| Publish and rollback | only when `SA360_MARKETING_OPERATOR_PUBLISH_ENABLED` is exactly `true` | same flag | no | no | same flag |
| View attribution and performance counts | capability reserved; this change returns no counts and no lead rows | same | no | no | same |
| Infrastructure, credentials, billing | no | yes | no | no | yes |
| Client lead exports | no | yes | no | no | yes |
| Inventory mutations | no | yes | no | no | yes |
| Delivery activation | no | yes | no | no | yes |
| Staff administration | no | yes | no | no | yes |
| Unrelated client pages | no | yes | team workspace allowlist only | no | yes |
| General Admin C.O.C. documents and APIs | no | yes | no | observer allowlist only | yes |

A person who also holds `team_workspace` keeps Team Workspace and gains `/marketing`. The team role still does not imply this permission.

## Authorization

- Documents under `/marketing` are the operator home. Sibling funnel and landing pages stay owned by their own work.
- `GET /admin/v1/marketing/access` returns the matrix and the actor. It does not return funnels, leads, clients, or credentials.
- The Admin C.O.C. browser helper attaches the admin API key only when the path is on the marketing allowlist in `@sa360/shared/marketing-operator-access`.
- When the caller is a named staff principal, that helper also sends a server-minted staff assertion. Minting failure does not call the API.
- The API hook applies only when a staff assertion is present. `marketing_operator` without `admin_coc` receives 403 outside the allowlist. `admin_coc` is unchanged. A team assertion is unchanged off the marketing allowlist and receives 403 on it.
- A request that presents only the shared admin API key stays a shared administrator. The browser never receives that key.
- Publish and rollback match the allowlist only when the flag is exactly `true`. Draft writes stay allowed.
- Grant and revoke run through Team Management and require a live `admin_coc` staff session. They are not applied by this change to any person.
- Revoking all staff access also clears `marketing_operator`. Changing Administrator, Manager, or Operations does not.
- Audit events use `StaffManagementEvent` kind `role_changed` with detail `marketing_operator_granted` or `marketing_operator_revoked`, and the actor is the administrator's principal id.

## Coordination

This permission is the value named by the funnel-management contract. Scheduling drafts, landing copy, and the funnel catalog remain on their own branches. Their paths are allowlisted here so a marketing operator can call them after those routes exist. Those routes still enforce their own admin checks until they adopt this permission.

`/clients` stays closed. Scheduling edits that still live on a client page are not opened by this permission.

## Migration

`20261130204500_staff_marketing_operator_permission` adds the enum value and inserts nothing. Apply it to the local databases only. Do not grant the permission in production from this change.

## Rollback

Leave the enum value in place. Revoke any grant row by the Team Management control, or set its status to `revoked`. Turn the publish flag off or remove it. Revert the application commit to remove the routes and the document gate. Do not drop `StaffPermission_one_effective_grant_key`.

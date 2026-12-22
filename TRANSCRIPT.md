
# Lead Desk — AI Assistance & Development Summary

**Project:** Marketing Mojito — Software Developer Intern Assignment  
**Technology Stack:** React, Node.js, Express, SQLite  
**AI Tool:** ChatGPT (OpenAI)

## 1. Development Overview

The assignment involved investigating and resolving six reported issues in an existing lead management application.

AI assistance was used extensively for repository inspection, root-cause analysis, code modifications, regression test development, documentation, and GitHub integration.

The existing application architecture was preserved, with changes focused on the reported incidents.

## 2. Technical Investigation and Fixes

| Incident | Root Cause | Resolution |
|---|---|---|
| Missing daily leads | Inconsistent timezone calculations | Implemented UTC-based IST date boundaries |
| Incorrect lead counter | Process-local state across server instances | Replaced in-memory counter with database aggregation |
| Slow lead listing | Repeated database queries | Consolidated queries and added indexes |
| Unauthorized lead access | Incomplete team-level authorization | Enforced role- and team-based access restrictions |
| Missing notes | Incorrect database migration condition | Added a forward-only data restoration migration |
| Duplicate submissions | Missing database-level idempotency | Added unique submission IDs and duplicate handling |

## 3. Testing and Verification

Regression tests were added for all six incidents.

Verification was performed through GitHub Actions using Node.js 22.

- All six regression tests failed against the original implementation.
- All six passed after the fixes.
- The existing tests continued to pass.
- The frontend production build completed successfully.

## 4. Engineering Considerations

The implementation focused on maintaining backward compatibility, preserving existing data, minimizing unnecessary changes, and enforcing access restrictions at the API layer.

Known limitations include the application's demonstration-only authentication mechanism and the lack of durable email retry handling.

## 5. Development References

**Repository:** https://github.com/nyshakatiyar/lead-desk

**Incident Documentation:** [INCIDENTS.md](https://github.com/nyshakatiyar/lead-desk/blob/main/INCIDENTS.md)

**Regression Tests:** [test/incidents.test.js](https://github.com/nyshakatiyar/lead-desk/blob/main/test/incidents.test.js)

**CI Verification:** [GitHub Actions](https://github.com/nyshakatiyar/lead-desk/actions)

---



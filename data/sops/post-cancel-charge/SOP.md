## Steps

1. **Verify the record** — Read the named merchant record and referenced evidence. Require a cancellation request/effective timestamp, evidence identifier or path, and the later charge's date and amount. Label every missing or conflicting fact; never invent it.
   - tools: file_read, glob_search, content_search
   - allow-tools: file_read, glob_search, content_search
   - on_failure: fail

2. **Draft the packet** — Write `cancelproof/cases/<merchant-slug>-<charge-date>/draft.md` containing a factual timeline, evidence index, merchant refund request, card-issuer dispute summary, requested remedy, and a checklist of unresolved facts. Do not send or submit anything.
   - tools: file_read, file_write
   - allow-tools: file_read, file_write
   - on_failure: fail

3. **Operator review gate** — Present the draft path and unresolved-facts checklist. Ask the operator to approve only if dates, amount, merchant, and evidence references are accurate.
   - kind: checkpoint
   - requires_confirmation: true
   - next: 4

4. **Finalize the reviewed packet** — Copy only operator-approved facts into `packet.md` beside the draft, mark it `READY FOR USER REVIEW — NOT SUBMITTED`, and return the local path plus the remaining manual submission steps.
   - tools: file_read, file_write
   - allow-tools: file_read, file_write
   - on_failure: fail

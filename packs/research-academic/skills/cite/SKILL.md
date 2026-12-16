---
name: cite
description: >-
  Handle citations in two modes. FORMAT: produce or fix in-text citations and a reference list in a named style (APA 7 by default), checking completeness, ordering and orphans in either direction. VERIFY: check that each cited source exists, that its metadata is right, that it has not been retracted, and that it actually supports the claim it is attached to, then return a per-citation verdict and a corrected reference list. USE WHEN the user says "cite this", "format my references", "build a bibliography", "check APA", "verify my citations", "fact-check these references", "does this source say that", "audit the citations". NOT FOR general prose editing (use the editor agent) or finding new sources (use research).
---

# cite

Two different questions, often asked together:

1. **FORMAT**: do the citations look right and is the reference list
   complete?
2. **VERIFY**: does each source exist, and does it say what it is cited
   for?

A perfectly formatted citation can misrepresent its source; a well-chosen
source can be formatted wrongly. On a near-final document, run FORMAT
first (cheap) and VERIFY second (slow), so verification works from a
clean list.

If the request is ambiguous ("check my citations"), ask which mode, or run
both.

## FORMAT mode

Default style is APA 7. Use another style if the user names one or the
document already follows one consistently.

Steps:

1. **Inventory.** Extract every in-text citation and every reference-list
   entry.
2. **Cross-check.** Report citations with no reference entry, and entries
   never cited.
3. **Fix in-text form.** APA 7 rules that are most often wrong:
   - One or two authors: (Smith, 2020), (Smith & Jones, 2020); in running
     text use "and": Smith and Jones (2020).
   - Three or more authors: (Smith et al., 2020) from the first citation.
   - Several works in one parenthesis: alphabetical by first author,
     separated by semicolons.
   - Same author and year: 2020a, 2020b.
   - Direct quotations carry a page or paragraph number.
4. **Fix entries.** Journal article pattern:
   `Author, A. A., & Author, B. B. (Year). Title in sentence case. Journal Name in Title Case, Volume(Issue), pages. https://doi.org/xx`
   Up to 20 authors are listed; the journal name and volume are italic;
   DOIs are written as URLs.
5. **Order and layout.** Alphabetical by first author's surname; hanging
   indent; double spacing if the document uses it.
6. **Fill gaps** (missing DOI, issue, pages) by looking the work up (see
   below). Never invent a missing field; mark it `[missing: pages]`.

Output: the corrected reference list, a list of in-text changes (location,
before, after), and the orphan report.

## VERIFY mode

For each citation, establish four things.

**1. The work exists and the metadata is right.** Look it up by DOI first,
then by title. Useful open sources (via WebFetch):

- Crossref: `https://api.crossref.org/works/<doi>` (authoritative
  metadata; retraction notices appear as `update-to` / relation fields).
- OpenAlex: `https://api.openalex.org/works/doi:<doi>` (metadata,
  `is_retracted`, open-access links).
- PubMed / Europe PMC for biomedical work; arXiv or the publisher page
  otherwise.

If a dedicated literature MCP server is connected (a reference manager, a
paper-search server), prefer it for full text.

**2. It is not retracted or corrected.** Check the retraction signal from
step 1; note corrections and expressions of concern.

**3. It supports the claim.** Read the relevant part of the source (the
abstract is often not enough for a specific claim; get full text when it is
open). Classify:

| Verdict | Meaning |
|---|---|
| Supported | The source makes this claim, at this strength |
| Overextended | The source supports a weaker or narrower claim |
| Misapplied | The source is about something adjacent |
| Contradicted | The source says the opposite, or later work overturns it |
| Unverifiable | Full text unavailable; judged on abstract only, or not at all |
| Not found | The work could not be located; possibly fabricated |

**4. It is the right source.** Is a secondary source cited where the
primary is available? Is there a much stronger or more recent source the
claim should rest on? Mention it; don't swap it in silently.

Output:

```
## Citation audit: <document>

| # | Citation | Claim (short) | Verdict | Evidence | Fix |
|---|---|---|---|---|---|

**Summary:** n supported, n overextended, n misapplied, n contradicted,
n unverifiable, n not found.

**Corrected reference list:** <full list with metadata fixes applied>
```

## Rules

- **Never fabricate.** No invented DOIs, page numbers, quotations or
  sources. "Not found" is a valid and important result.
- **Quote the evidence.** For every non-"supported" verdict, quote or
  pinpoint the passage that grounds it.
- **Abstract-only judgements are labelled.** Say when full text was not
  available.
- **The author decides.** Propose rewordings for overextended claims; don't
  rewrite the argument.

## See also

- `research`: find sources for an unsupported claim.
- `researcher` agent: deeper sourcing on a contested point.

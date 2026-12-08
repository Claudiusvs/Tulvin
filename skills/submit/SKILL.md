---
name: submit
description: Package a hardened manuscript for a specific publication venue — the one-time, venue-specific PUBLICATION-PACKAGING phase of the research lifecycle (the research lifecycle proposal). Reformats the manuscript and references to the target journal/registry style, drafts a tailored cover letter, preps figures and supplementary materials with a manifest, builds the author/ethics forms checklist and the venue submission checklist, and scaffolds point-by-point responses-to-reviewers on revision rounds. DISTINCT from `harden` (which improves and verifies the work); `submit` SHIPS it. USE WHEN the user says "submit", "prepare for submission", "format for journal", "format for the registry", "cover letter", "ready for publication", "package the manuscript", "build the submission package", "respond to reviewers", "rebuttal", "point-by-point response", "submission checklist", "conflict-of-interest form", "data availability statement", or names a target venue and asks to get a finished manuscript ready to send.
---

# submit — Publication Packaging

Take a **hardened** manuscript and **package** it for one specific publication
venue. This is one-time production work, per output, driven entirely by the
target venue's rules. `submit` does not improve the science or the prose — that
is `harden`'s job. `submit` ships what `harden` finished.

## Position in the lifecycle

`submit` is the **publication-packaging** phase of the the research lifecycle proposal
`-pipeline` family:

```
… → harden → submit → defend → …
        (verify/improve)   (package/ship)   (anticipate Q&A)
```

- **Upstream** (`harden`): produces `manuscript-final.md` — citations verified,
  prose polished, integrity checked, peer-review concerns resolved. `submit`
  trusts that work; it does not re-litigate it.
- **This phase** (`submit`): converts that one hardened manuscript into a
  venue-ready **submission package** for a single named venue. Run it again,
  fresh, for each additional venue.
- **Downstream** (`defend`): prepares for reviewer/examiner questions once the
  package is out the door.

`submit` is **independently invocable** (point it at any finished manuscript +
a venue) and is also the phase invoked between `harden` and `defend` inside
`manuscript-pipeline` and `study-pipeline`.

> **Note — `harden`, `defend`, and the `*-pipeline` skills are the other
> lifecycle phases.** If they are not yet on disk in this stack, `submit` still runs
> standalone: it only requires a finished manuscript and a venue. The lifecycle
> references above describe the intended composition, not a hard dependency.

## Artifact contract

**REQUIRES (input):**
- `manuscript-final.md` — the hardened manuscript (from `harden`, or any
  finished draft the user supplies).
- **The target venue** — journal, conference, preprint server, or registry
  (e.g. "JAMA", "NeurIPS", "bioRxiv", "OSF preregistration",
  "ClinicalTrials.gov").
- **The venue's author guidelines** — pasted, linked, or attached by the user.
  Venue rules drive every downstream artifact, so this is gathered **first**
  (see *Step 0*).

**PRODUCES (output):** a `submission-package/` folder:

```
submission-package/
├── <venue>-manuscript.md        # manuscript reformatted to venue style
├── cover-letter.md              # tailored to the venue + editor
├── figures/                     # venue-spec figures (resolution/format/numbering)
├── supplementary/               # supplementary materials, venue-named
├── manifest.md                  # every file, what it is, where it goes in the portal
├── forms-checklist.md           # authorship / COI / data-availability / ethics / ORCID / funding
├── submission-checklist.md      # venue limits, structured abstract, highlights, keywords
└── response-to-reviewers.md     # ONLY on revision rounds (R1, R2, …)
```

Each artifact is real, venue-specific, and ready to paste into the submission
portal or attach to it.

## What `submit` orchestrates

`submit` is an orchestrator. It leans on **author** for the prose
artifacts (cover letter, rebuttals, abstract reshaping) and on the
`cite` standard for reference reformatting. It does not invent venue
rules — it **asks the user** for them and then applies them faithfully.

| Artifact | How it's produced | Agent / standard |
|---|---|---|
| Venue-formatted manuscript | Restructure sections, headings, word/abstract limits to venue template | self (structure) + author (prose reshaping) |
| Reference reformatting | Convert citation style (APA ↔ Vancouver ↔ journal-specific numbered/author-date) | `cite` standard + venue spec |
| Cover letter | Tailored to venue scope, editor, novelty, fit | **author** |
| Figures prep | Resolution, file format, numbering, captions, color-mode per venue | self + author (captions) |
| Supplementary prep + manifest | Collate, rename to venue convention, list in manifest | self |
| Forms checklist | Authorship, COI, data-availability, ethics/IRB, ORCID, funding | self (from venue + user inputs) |
| Submission checklist | Word/figure limits, structured abstract, highlights, keywords | self (from venue spec) |
| Response-to-reviewers | Point-by-point rebuttal scaffolding (revision rounds) | **author** |

## Workflow

### Step 0 — Establish the venue (ASK FIRST)

**Venue rules drive everything, so gather them before touching the manuscript.**
Ask the user (batch these; don't interrogate one at a time):

1. **Which venue?** Journal / conference / preprint server / registry, by name.
2. **Author guidelines** — paste the link or the relevant text. If the user
   has only a URL and web access is available, offer to fetch it; otherwise ask
   for the key rules directly.
3. **Submission type** — new submission, or a **revision round** (R1/R2…)? If a
   revision, ask for the decision letter and reviewer comments.
4. **The hardened manuscript** — confirm the path to `manuscript-final.md` (or
   the file the user is treating as final).

From the guidelines, extract and record the venue rule-set:

- Citation/reference style (APA, Vancouver, numbered, journal-specific).
- Word limits (whole manuscript, abstract) and abstract structure
  (unstructured vs. structured: Background/Methods/Results/Conclusions).
- Figure/table limits, formats, resolution, color policy, placement (inline vs.
  end-of-file vs. separate upload).
- Required extras: highlights, keywords (count + thesaurus), graphical
  abstract, lay summary.
- Required statements: data availability, COI, funding, ethics/IRB, author
  contributions (CRediT), ORCID.
- Anonymization rules (double-blind venues: strip author-identifying content).

> If any rule is unknown and cannot be retrieved, **flag it as an open item in
> the submission checklist** rather than guessing. Do not fabricate a venue's
> requirements.

### Step 1 — Reformat the manuscript to the venue

- Apply the venue's section order, heading style, and word/abstract limits.
- Reshape the abstract to the venue's structure (delegate prose reshaping to
  author if structured-abstract conversion is non-trivial).
- For double-blind venues, produce an anonymized variant (and note the
  title-page/acknowledgments split in the manifest).
- Write to `submission-package/<venue>-manuscript.md`. Do **not** overwrite the
  input `manuscript-final.md`.

### Step 2 — Reformat references

- Convert the bibliography and in-text citations to the venue's style using the
  `cite` standard as the baseline and the venue spec as the override
  (author-date → numbered, abbreviated journal names, DOI policy, et al. rules).
- Verify in-text markers and the reference list stay in sync after conversion.

### Step 3 — Cover letter (author)

Delegate to **author** with: venue scope, editor name (if known), the
manuscript's core contribution, why it fits this venue, any required statements
the venue wants in the letter (e.g. no prior publication, no concurrent
submission, suggested/excluded reviewers). Output: `cover-letter.md`.

### Step 4 — Figures + supplementary + manifest

- Stage figures into `figures/` at the venue's required resolution/format/color
  mode, numbered per venue convention; confirm captions are standalone
  (author for caption prose if needed).
- Collate supplementary materials into `supplementary/`, renamed to the venue's
  naming convention.
- Write `manifest.md`: every file in the package, what it is, and where it goes
  in the submission portal (main document, separate figure uploads,
  supplementary, cover letter field, etc.).

### Step 5 — Forms + submission checklists

- `forms-checklist.md`: authorship list + order, corresponding author, ORCID
  per author, COI declarations, data-availability statement, ethics/IRB
  approval + number, funding/grant numbers, CRediT contributions — each marked
  ☐ pending / ☑ ready, with the exact text where the user has supplied it.
- `submission-checklist.md`: every venue gate (word count vs. limit, figure
  count vs. limit, abstract structure present, highlights, keywords, required
  statements present), each marked ☑/☐, with open items from Step 0 surfaced at
  the top.

### Step 6 — Response-to-reviewers (revision rounds only)

If this is a revision round, delegate to **author** to scaffold
`response-to-reviewers.md`:

- Quote each reviewer comment verbatim.
- Under each, a structured response slot: what changed, where (section /
  line / figure), and the rationale — or a respectful, reasoned decline.
- Open with a brief thank-you-and-summary paragraph.
- Cross-reference the revised manuscript so every promised change is traceable.

The user fills in the substantive responses; `submit` builds the rigorous,
complete scaffold so nothing is missed.

### Step 7 — Hand off

Report the package contents and any open items (☐) the user must resolve before
submitting. If running inside a `-pipeline`, hand the package and open-item list
forward to `defend`.

## Operating rules

- **Ask for the venue first.** Never reformat against assumed rules.
- **Never fabricate venue requirements.** Unknown rule → open item, not a guess.
- **Don't re-do `harden`'s work.** `submit` packages; it does not re-verify
  citations, re-polish prose, or re-run integrity checks. If the manuscript is
  visibly not hardened, say so and recommend running `harden` first.
- **One venue per package.** For a second venue, run `submit` again from the
  hardened source — do not mutate an existing package in place.
- **Preserve the author's voice and the input file.** Write only into
  `submission-package/`; leave `manuscript-final.md` untouched.
- **Anonymize when the venue is double-blind.** Strip author-identifying content
  and note it in the manifest.

## Quick examples

**New journal submission**
```
User: "Format my paper for submission to JAMA and write the cover letter."
→ Step 0: ask for JAMA author guidelines + confirm manuscript path
→ Steps 1–5: Vancouver references, structured abstract, cover letter
  (author), figures at JAMA spec, forms + submission checklists
→ Returns: submission-package/ with open items flagged
```

**Preprint / registry**
```
User: "Package this for a bioRxiv preprint."
→ Step 0: bioRxiv rules (license, category, no formal references reformat)
→ Lighter package: manuscript + figures + manifest + minimal forms checklist
```

**Revision round**
```
User: "Reviewers came back. Help me respond and resubmit to NeurIPS."
→ Step 0: ask for decision letter + reviewer comments (revision = yes)
→ Step 6: response-to-reviewers.md scaffold (author), cross-referenced
  to the revised manuscript; refresh the submission checklist for resubmission
```

## Supplementary resources

- Submission-checklist template: `assets/submission-checklist-template.md`
- Forms-checklist template: `assets/forms-checklist-template.md`
- Cover-letter scaffold: `assets/cover-letter-template.md`
- Response-to-reviewers scaffold: `assets/response-to-reviewers-template.md`
- Manifest template: `assets/manifest-template.md`
- Citation standard: `~/.claude/skills/cite/SKILL.md`
- Prose agent: `agents/author.md`

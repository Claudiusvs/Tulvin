---
name: global-economics
description: Global economic indicators with trend analysis and cross-metric correlation. US sources LIVE (FRED, EIA, Treasury, BLS, Census — 68 indicators). EU/DE/UK adapter scaffolds in place (ECB SDW Tulvin-implemented; Eurostat / Bundesbank / Destatis / ONS / Bank of England as skeleton stubs awaiting fetch() implementation). Canonical normalized schema at adapters/MetricSeries.md. USE WHEN GDP, inflation, unemployment, economic metrics, gas prices, how is the economy, update data, refresh data, get current state, economic overview, FRED, ECB, Eurostat, Bundesbank, ONS, Bank of England, eurozone, German economy, UK economy, US metrics, EU metrics, economic trends, global economics, cross-region comparison.
---

# global-economics

Tulvin-native economic-indicators skill — ported from PAI USMetrics
Pack 2026-05-24 (#037 minimum-viable, under #028 Phase 2). RENAMED
expanded from `USMetrics` (scope expanding
from US-only to multi-market for AI/agentic/algo trading context).

## Status

**Minimum-viable port done.** This commit:
- Renames USMetrics → global-economics (frontmatter + skill name)
- Preserves all existing US capability (FRED + EIA + Treasury + BLS + Census)
- Swaps the runtime symlink from PAI fork to Tulvin

**Expansion to EU/DE/UK sources is the next-session work** per the
#033 scaffold (PR #17). Adapters for ECB SDW, Eurostat, Bundesbank,
Destatis, ONS, Bank of England TBD.

## Provenance

Sourced from `PAI-fork/Packs/USMetrics/src/` (Daniel Miessler).
Tulvin-adapted: lowercase-kebab skill name; rename to
`global-economics`; description expanded to reference future
multi-market scope; deprecated SKILLCUSTOMIZATIONS reference
stripped.


## 🚨 MANDATORY: Voice Notification (REQUIRED BEFORE ANY ACTION)

**You MUST send this notification BEFORE doing anything else when this skill is invoked.**

1. **Send voice notification**:
   ```bash
   curl -s -X POST http://localhost:8888/notify \
     -H "Content-Type: application/json" \
     -d '{"message": "Running the WORKFLOWNAME workflow in the global-economics skill to ACTION"}' \
     > /dev/null 2>&1 &
   ```

2. **Output text notification**:
   ```
   Running the **WorkflowName** workflow in the **USMetrics** skill to ACTION...
   ```

**This is not optional. Execute this curl command immediately upon skill invocation.**

# global-economics — Economic & Social Indicator Analysis (US LIVE; EU/DE/UK in progress)

**Purpose:** Analyze global economic and social metrics across multiple regions. US baseline LIVE via the Substrate Global-Common-Metrics dataset (originally US-Common-Metrics). EU/DE/UK adapter scaffolds in place (see `adapters/`); real fetch implementations in progress per the canonical `MetricSeries` schema. Provides trend analysis, cross-metric correlation, cross-region comparison, pattern detection, and research recommendations.

## Data Sources

US (LIVE; canonical adapters in `Tools/`):
- **Location:** Configure your data directory path (e.g., `${TULVIN_HOME}/data/Global-Common-Metrics/`)
- **Master Document:** `Global-Common-Metrics.md` (originally US-Common-Metrics.md, 68 US indicators across 10 categories; multi-region expansion pending)
- **Source Documentation:** `source.md` (full methodology)
- **Underlying APIs:** FRED, EIA, Treasury FiscalData, BLS, Census, CDC, EPA

EU / DE / UK (SCAFFOLDED, fetch impls pending):
- **Adapters dir:** `adapters/` (per-source modules; see `adapters/README.md`)
- **Canonical schema:** `adapters/MetricSeries.md` (the shape every adapter returns)
- **ECB SDW** — Tulvin-implemented `fetchSeries()` (network-blocked in sandbox but structurally complete); 5 seeded indicators
- **Eurostat / Bundesbank / Destatis / ONS / Bank of England** — skeleton stubs awaiting fetch() implementation


## Workflow Routing

**When executing a workflow, output this notification directly:**

```
Running the **WorkflowName** workflow in the **USMetrics** skill to ACTION...
```

### Available Workflows

| Workflow | Description | Use When |
|----------|-------------|----------|
| **UpdateData** | Fetch live data from APIs and update Substrate dataset | "Update metrics", "refresh data", "pull latest", "update Substrate" |
| **GetCurrentState** | Comprehensive economic overview with multi-timeframe trend analysis | "How is the economy?", "economic overview", "get current state", "US metrics analysis" |

## Workflows

### UpdateData

**Full documentation:** `Workflows/UpdateData.md`

**Purpose:** Fetch live data from FRED, EIA, Treasury APIs and populate the Substrate US-Common-Metrics dataset files. This must run before GetCurrentState to ensure data is current.

**Execution:**
```bash
bun ~/.claude/skills/global-economics/Tools/UpdateSubstrateMetrics.ts
```

**Outputs:**
- `US-Common-Metrics.md` - Updated with current values
- `us-metrics-current.csv` - Machine-readable snapshot
- `us-metrics-historical.csv` - Appended time series

**Trigger phrases:**
- "Update the US metrics"
- "Refresh the economic data"
- "Pull latest metrics"
- "Update Substrate dataset"

---

### GetCurrentState

**Full documentation:** `Workflows/GetCurrentState.md`

**Produces:** A comprehensive overview document analyzing:
- 10-year, 5-year, 2-year, and 1-year trends for all major metrics
- Cross-category interplay analysis
- Pattern detection and anomalies
- Research recommendations

**Trigger phrases:**
- "How is the US economy doing?"
- "Give me an economic overview"
- "What's the current state of US metrics?"
- "Analyze economic trends"
- "US metrics report"

## Metric Categories Covered

1. **Economic Output & Growth** - GDP, industrial production, retail sales
2. **Inflation & Prices** - CPI, PCE, gas prices, oil prices
3. **Employment & Labor** - Unemployment, payrolls, jobless claims, quit rate
4. **Housing** - Home prices, mortgage rates, housing starts
5. **Consumer & Personal Finance** - Sentiment, saving rate, credit
6. **Financial Markets** - Interest rates, Treasury yields, volatility
7. **Trade & International** - Trade balance, USD index
8. **Government & Fiscal** - Federal debt, budget deficit, spending
9. **Demographics & Social** - Population, inequality, poverty
10. **Health & Crisis** - Deaths of despair, air quality, life expectancy

## API Keys Required

For live data fetching:
- `FRED_API_KEY` - Federal Reserve Economic Data
- `EIA_API_KEY` - Energy Information Administration

## Tools

| Tool | Purpose |
|------|---------|
| `tools/UpdateSubstrateMetrics.ts` | **Primary** - Fetch all metrics, update Substrate files |
| `Tools/FetchFredSeries.ts` | Fetch historical data from FRED API |
| `tools/GenerateAnalysis.ts` | Generate analysis report from Substrate data |

## Example Usage

```
User: "How is the US economy doing? Give me a full analysis."

→ Invoke GetCurrentState workflow
→ Fetch current + historical data for all metrics
→ Calculate 10y/5y/2y/1y trends
→ Analyze cross-metric correlations
→ Identify patterns and anomalies
→ Generate research recommendations
→ Output comprehensive markdown report
```

## Output Format

The GetCurrentState workflow produces a structured markdown document:

```markdown
# US Economic State Analysis
**Generated:** [timestamp]
**Data Sources:** FRED, EIA, Treasury, BLS, Census

## Executive Summary
[Key findings in 3-5 bullets]

## Trend Analysis by Category
### Economic Output
[10y/5y/2y/1y trends with analysis]
...

## Cross-Metric Analysis
[Correlations, leading indicators, divergences]

## Pattern Detection
[Anomalies, regime changes, emerging trends]

## Research Recommendations
[Suggested areas for deeper investigation]
```

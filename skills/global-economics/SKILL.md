---
name: global-economics
description: Global economic indicators with trend analysis and cross-metric correlation. US sources via FRED, EIA, Treasury, BLS, Census (68 indicators). EU/DE/UK sources via ECB SDW, Eurostat, Bundesbank, ONS, Bank of England. USE WHEN GDP, inflation, unemployment, economic metrics, gas prices, how is the economy, update data, refresh data, get current state, economic overview, FRED, ECB, Eurostat, Bundesbank, ONS, Bank of England, eurozone, German economy, UK economy, US metrics, EU metrics, economic trends, global economics, cross-region comparison.
---

# global-economics

Global economic indicators skill for multi-region trend analysis and cross-metric
correlation. Adapted from Daniel Miessler's PAI USMetrics Pack (MIT), expanded to
cover EU/DE/UK sources.

## Data Sources

**US (primary coverage):**
- FRED — Federal Reserve Economic Data (GDP, unemployment, inflation, housing)
- EIA — Energy Information Administration (gas prices, oil)
- Treasury FiscalData — federal debt and deficits
- BLS — Bureau of Labor Statistics (employment, payrolls, quit rates)
- Census — trade balance, retail sales, population

**EU / DE / UK:**
- ECB SDW — European Central Bank Statistical Data Warehouse
- Eurostat — EU-wide statistics
- Bundesbank / Destatis — German statistics
- ONS — UK Office for National Statistics
- Bank of England — UK monetary policy data

## API Keys Required

For live data fetching:
- `FRED_API_KEY` — Federal Reserve Economic Data
- `EIA_API_KEY` — Energy Information Administration

## Metric Categories

1. **Economic Output & Growth** — GDP, industrial production, retail sales
2. **Inflation & Prices** — CPI, PCE, gas prices, oil prices
3. **Employment & Labor** — Unemployment, payrolls, jobless claims, quit rate
4. **Housing** — Home prices, mortgage rates, housing starts
5. **Consumer & Personal Finance** — Sentiment, saving rate, credit
6. **Financial Markets** — Interest rates, Treasury yields, volatility
7. **Trade & International** — Trade balance, USD index
8. **Government & Fiscal** — Federal debt, budget deficit, spending
9. **Demographics & Social** — Population, inequality, poverty
10. **Health & Crisis** — Deaths of despair, air quality, life expectancy

## GetCurrentState Workflow

Produces a comprehensive economic overview covering:

- 10-year, 5-year, 2-year, and 1-year trends for all major metrics
- Cross-category interplay analysis (e.g. inflation vs. employment vs. Fed rates)
- Pattern detection and anomalies
- Cross-region comparison (US vs. EU/DE/UK where data is available)
- Research recommendations

**Trigger phrases:**
- "How is the economy doing?"
- "Give me an economic overview"
- "What's the current state of US metrics?"
- "Analyze economic trends"
- "Compare US and EU economic conditions"

## Output Format

```markdown
# Economic State Analysis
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

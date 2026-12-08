---
name: scraping
description: Web scraping via progressive escalation (Chrome-header curl, Playwright browser, Bright Data proxy) and social media platform actors (Apify). USE WHEN scraping, Bright Data, proxy, crawl, scrape URL, Twitter scraping, Instagram scraping, LinkedIn scraping, TikTok scraping, YouTube scraping, Facebook scraping, Google Maps, Amazon scraping, Reddit scraping, Apify, bot detection, CAPTCHA, spider, four tier scrape, site blocking.
---

# scraping

Consolidated web scraping orchestrator with two sub-skills covering progressive
multi-tier URL scraping and social media platform actors. Adapted from Daniel
Miessler's PAI Scraping Pack (MIT).

## Workflow Routing

| Request Pattern | Route To |
|---|---|
| Bright Data, proxy, crawl, progressive scraping, Chrome headers, bot detection | `BrightData/SKILL.md` |
| Twitter, Instagram, LinkedIn, TikTok, YouTube, Facebook, Google Maps, Amazon, Reddit, Apify | `Apify/SKILL.md` |

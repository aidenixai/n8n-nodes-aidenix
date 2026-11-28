# n8n-nodes-aidenix

[![npm version](https://img.shields.io/npm/v/n8n-nodes-aidenix.svg)](https://www.npmjs.com/package/n8n-nodes-aidenix)
[![npm downloads](https://img.shields.io/npm/dm/n8n-nodes-aidenix.svg)](https://www.npmjs.com/package/n8n-nodes-aidenix)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE.md)

An [n8n](https://n8n.io) community node for [Aidenix](https://aidenix.com) — B2B data on people and companies inside your workflow: find the people who fit, check whether an email is still worth sending to, and see the moment behind a person or a company. Lead scoring against your ICP with a drafted first message is there too.

Operations are grouped into five resources: **Person**, **Company**, **Email**, **Fit Scoring** and **Account**.

![Aidenix node — input parameters and the flat output it produces](./docs/screenshot1.png)

---

## Table of contents

- [Why Aidenix](#why-aidenix)
- [Features](#features)
- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Credentials](#credentials)
- [Quick start](#quick-start)
- [Operations](#operations)
- [Response schema](#response-schema)
- [Common workflow patterns](#common-workflow-patterns)
- [Error handling](#error-handling)
- [Idempotency & retries](#idempotency--retries)
- [Troubleshooting](#troubleshooting)
- [Compatibility](#compatibility)
- [Resources & support](#resources--support)
- [License](#license)

---

## Why Aidenix

A work email can pass every verifier and still belong to someone who left — the server keeps the mailbox, or the domain accepts everything. Aidenix answers the questions a list actually needs before you send: is the person still there, and if not, where they went; who else at the company decides; what changed at the company lately.

- **Input**: filters, a work email, a LinkedIn slug or a company domain
- **Output**: people with work emails and phones, a verdict on the address, the career and company moment, and — if you want it — an ICP fit score with a drafted email

Contacts come from professional sources only; leaked and consumer files are never used. Opted-out people are excluded.

## Features

- **Person → Search** — people by title, level, company, location and timing (new in role, left a company, overdue for a move), with work emails and phones. One request per person returned.
- **Person → Signals** — the career moment: months in the seat, what they publish, when to reach them. Works even when the address is dead.
- **Company → Signals** — hiring velocity, funding and product signals, a growth / reorg / stealth / stable verdict with the timing.
- **Company → People** — the team with the work addresses to reach them, ranked by who decides (admin accounts).
- **Email → Intel / Intel (Bulk)** — does the mailbox accept mail (catch-all aware), is the person still there, where they moved and their new work email.
- **Fit Scoring** — an ICP fit score (0–100) with a researched summary and a first email + LinkedIn message; whole lists in batches; ICP profiles built from a website.
- **Account** — plan and quota left, and recording an opt-out.
- **Built-in idempotency** — deterministic `Idempotency-Key` per item, so retried executions reuse the cached server response instead of paying twice.
- **Automatic retry** on `409 in_progress` (still computing) and `504 timeout`, with configurable backoff.
- **Standard n8n error handling** via `NodeApiError`, with full **Continue On Fail** support.

Workflows saved with earlier versions keep working: the operation is stored by name, and the resource only groups the menu.

## Prerequisites

- An n8n instance (Cloud or self-hosted), **n8n v1.0+ recommended**.
- An Aidenix account and an API token — see [Getting an API token](#getting-an-api-token).
- For self-hosted n8n: Node.js **18.10+** (this matches n8n's own engine requirement).

## Installation

### n8n Cloud / self-hosted UI

1. Open **Settings → Community Nodes**.
2. Click **Install a community node**.
3. Enter the package name:
   ```
   n8n-nodes-aidenix
   ```
4. Accept the risk prompt and click **Install**.

The Aidenix node appears in the node picker as **Aidenix**.

### Manual install (self-hosted, advanced)

```bash
cd ~/.n8n/custom   # create if missing
npm install n8n-nodes-aidenix
# restart n8n
```

## Credentials

### Getting an API token

1. Sign up or log in at [aidenix.com](https://aidenix.com).
2. Open your **Profile → API Tokens**.
3. Click **Generate token**, copy the value (it's shown only once — store it somewhere safe).
4. In n8n, create a new **Aidenix API** credential and paste the token into the **API Token** field.

### Credential fields

| Field      | Required | Default                  | Description                                                                                   |
| ---------- | -------- | ------------------------ | --------------------------------------------------------------------------------------------- |
| API Token  | Yes      | —                        | Token issued in the Aidenix dashboard. Stored encrypted by n8n; sent as `X-API-Token` header. |
| Base URL   | No       | `https://api.aidenix.com` | Override only for dedicated tenants or self-hosted Aidenix.                                   |

> **Security note:** the node refuses to log the token and warns if Base URL is plain HTTP to a non-loopback host. Keep Base URL on `https://` in all real environments.

## Quick start

A minimal "score-and-send" workflow:

1. Add a **Schedule Trigger** (or any trigger producing leads).
2. Add a **Google Sheets / Airtable** node to read a list of leads — each row should have an `email` (or `linkedin_slug`) column.
3. Add the **Aidenix** node:
   - **Operation**: `Business Fit`
   - **Query**: `={{ $json.email }}`
   - Leave **Options** at their defaults.
4. Add an **IF** node:
   - Condition: `={{ $json.fit_score_pct }}` ≥ `70`
5. On the `true` branch, add **Gmail / Outlook** with:
   - Subject: `={{ $json.email_subject }}`
   - Body: `={{ $json.email_message }}`

That's the whole pipeline. Idempotency is on by default — re-running a *failed execution* reuses the cached Aidenix response instead of paying for it twice. Running the workflow again on the same lead in a new execution is a fresh computation.

Optional inputs — Deliverability, Enrich, Relationships, Roles, Top, Batch Name, Only With Contacts — sit under **Additional Fields**, so the form shows only what an operation needs.

## Operations

### Business Fit

Evaluates ICP fit for a contact and generates personalized outreach.

| Parameter | Type   | Required | Description                                                                  |
| --------- | ------ | -------- | ---------------------------------------------------------------------------- |
| Query     | string | Yes      | LinkedIn slug (`jane-doe-12345`) **or** email (`jane@acme.com`). Auto-detected. |

#### Options

| Option                   | Default        | Description                                                                                                                                |
| ------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Idempotency Key Strategy | Deterministic  | `Deterministic` — UUID v5 from `workflowId + executionId + itemIndex + query`. Replays reuse the cached response. `Random` — new UUID v4 per item. `Custom` — supply your own. |
| Idempotency Key          | —              | Only used when strategy is `Custom`. Useful when the key comes from an upstream node, e.g. `={{ $json.idempotency_key }}`.                  |
| Max Retries (409 / 504)  | 10             | Retries when the API responds with `409 in_progress` or `504 timeout`.                                                                     |
| Retry Delay (Ms)         | 5000           | Delay between retries.                                                                                                                     |

The retry options apply to every operation. The idempotency options apply to Business Fit only — every other operation either reads (a repeat is safe by nature) or is idempotent on the server side.

### Email Intel

Is the address worth contacting at all. Two independent questions — does the mailbox accept mail, and is the person still there — because a live mailbox at a stale address bounces the deal, not the message. Run it before Business Fit to avoid personalizing for someone who left.

| Parameter      | Type    | Required | Description                                                                                     |
| -------------- | ------- | -------- | ----------------------------------------------------------------------------------------------- |
| Email          | string  | Yes      | The address to assess.                                                                          |
| Deliverability | boolean | No       | Add the SMTP layer. Slow, and blind on catch-all domains, where the person layer decides instead. |
| Enrich         | boolean | No       | Add the dossier: address age, breach exposure, domain reputation, footprint, company card. Slow.  |

Branch on `verdict` (`current-likely`, `former-person-moved`, `former-flagged-historic`, `domain-rebrand`, `personal-mailbox`, `ambiguous-generic-alias`, `unknown-not-in-data`, `uncertain`) or, more simply, on `recommendation.action` (`send`, `caution`, `verify`, `skip`).

For `former-person-moved`, `person.new_work_emails` carries their work address at the new company when one is known from professional sources (about half of movers; not SMTP-checked).

### Person Signals

Who the person is and what is going on with them: role and grade, the career trajectory from dates, what they publish themselves, whose content they read, and a verdict with the career moment and how to approach it. It works even when the address is dead, because the person is resolved to their current employer.

| Parameter | Type   | Required | Description                                                              |
| --------- | ------ | -------- | ------------------------------------------------------------------------ |
| Person    | string | Yes      | Email, LinkedIn profile URL, or slug.                                    |

Asked by email, the response carries no `name` and no `slug` — turning a mailbox into an identity is exactly what this API refuses to do, and `identifiers_withheld` says so. Ask by profile URL or slug and the name comes back, since you already hold it. When `match_confidence` is `low`, check `linked_profiles`: above one, several people stand behind that address and the most corroborated was taken.

### Company Signals

The account moment behind the lead: firmographics and revenue, team makeup, hiring velocity from career dates (which catches layoffs a static card misses), activity signals, geo footprint, and a `growth` / `reorg` / `stealth` / `stable` verdict with the outreach timing. Employee names are never returned — only business signals. One call per account covers every lead from it.

| Parameter     | Type    | Required | Description                                                                                       |
| ------------- | ------- | -------- | --------------------------------------------------------------------------------------------------- |
| Company       | string  | Yes      | Domain (resolved exactly) or company name (resolved heuristically).                               |
| Relationships | boolean | No       | Expand the attention teaser into the full map: orgs the team follows, accounts influencing the buyer, internal amplifiers by role. |
| Enrich        | boolean | No       | Add the model read of that map. Needs Relationships on; adds around 20 seconds.                   |

### Person Search

People who fit — by role, company and timing — with their contacts: name, title, company, LinkedIn, the work email at the current employer, all known work emails, personal emails and phones from professional sources, months in role and why they matched. Opted-out people are excluded. Each person comes out as its own item and costs one request; the node follows the pages itself, so set a Limit or turn on Return All.

| Parameter          | Type    | Required | Description |
| ------------------ | ------- | -------- | ----------- |
| Filters (JSON)     | json    | Yes      | AND across keys, OR inside a list. Who: `titles`, `levels`, `departments`, `decision_makers`, `countries`, `states`, `cities`, `skills`, `programming_languages`. Where: `industries`, `company_size_min/max`, `company_countries`, `technologies`, `company_hiring`, `funded_since`, `founded_after`, `domains`, `companies`, `exclude_domains`. Timing: `new_in_role_days`, `past_companies`, `overdue_only`, `likes_posts_of`, `engages_with_topics`. |
| Return All         | boolean | No       | Follow every page. Each person still costs one request. |
| Limit              | number  | No       | How many people to return when Return All is off. Default 50. |
| Only With Contacts | boolean | No       | Additional field: skip people without any email or phone. |

### Company People

One company's team with the work addresses to reach them, ranked by who decides. **Admin accounts only** — other tokens get 403.

### Email Intel (Bulk)

The same address check across a whole list in one call, so a list can be triaged before any analysis is spent on it. The slow layers apply per address, so a long list with Deliverability or Enrich on takes minutes.

| Parameter      | Type    | Required | Description                                                     |
| -------------- | ------- | -------- | --------------------------------------------------------------- |
| Emails         | string  | Yes      | Addresses separated by commas or newlines. Up to 50 per call, 10 with Deliverability or Enrich. |
| Deliverability | boolean | No       | Add the SMTP layer to every address.                            |
| Enrich         | boolean | No       | Add the dossier to every address.                               |

### Score a List

Submits a batch of contacts and returns a batch ID. Contacts analysed earlier come from cache and cost nothing new; duplicates inside the list are dropped before anything is spent.

| Parameter  | Type   | Required | Description                                                        |
| ---------- | ------ | -------- | ------------------------------------------------------------------ |
| Contacts   | string | Yes      | Contacts separated by commas or newlines. Up to 10000 per batch.   |
| Batch Name | string | No       | A name so the batch is findable later.                             |

### Batch Status

How far along a batch is: done, pending, failed, served from cache, and how many scored 60 or above — the list worth exporting. Poll this rather than the results page.

| Parameter | Type   | Required | Description                             |
| --------- | ------ | -------- | --------------------------------------- |
| Batch ID  | string | Yes      | The ID returned by **Score a List**.    |

### Batch Results

The analyses themselves, one item per contact. The node follows the pages itself.

| Parameter | Type   | Required | Description                                     |
| --------- | ------ | -------- | ----------------------------------------------- |
| Batch ID  | string | Yes      | The ID returned by **Score a List**.            |
| Return All | boolean | No      | Read every page of the batch.                   |
| Limit     | number | No       | How many analyses to return when Return All is off. Default 50. |

### Account Context

Plan, quota used and left, when the period resets, and which ICP profile scores are currently weighted against. Worth checking before a large batch.

### ICP Profiles

Every saved profile with its ID, and which one is active.

### Build ICP Profile

Reads a website and saves it as an ICP profile. **The new profile becomes the active one**, so every later score is weighted by it — put this at the start of a workflow deliberately, not in a loop.

| Parameter   | Type   | Required | Description                        |
| ----------- | ------ | -------- | ---------------------------------- |
| Website URL | string | Yes      | The site to read.                  |

### Record Opt-Out

Records that a contact asked to be left alone. An email, a phone number, or a LinkedIn URL — recognised and stored in normalised form. Recording the same contact twice does not create a second record.

| Parameter | Type   | Required | Description                                    |
| --------- | ------ | -------- | ---------------------------------------------- |
| Contact   | string | Yes      | Email, phone number, or LinkedIn URL.          |

## Response schema

The node returns a flat JSON object per input item:

```json
{
  "job_id": "9f1c…",
  "status": "completed",
  "query": "jane-doe-12345",
  "fit_score_pct": 82,
  "person_description": "Jane — CTO at a fintech startup, ~50 engineers, recently raised Series B.",
  "email_subject": "Quick question about your payment flow",
  "email_message": "Hi Jane, …",
  "linkedin_message": "Hi Jane, …",
  "logic_explanation": [
    "Role matches ICP (technical decision-maker)",
    "Company at the right stage (post-Series B)"
  ],
  "strategy": "Practical, problem-first approach",
  "strategy_do": ["Mention the specific pain", "Be concrete about ROI"],
  "strategy_dont": ["Don't open with generic claims", "Don't reference unrelated case studies"]
}
```

All fields are safe to reference directly in downstream nodes via `={{ $json.field_name }}`.

## Common workflow patterns

### 1. Trigger → Score → Conditional send

![Workflow: Execute → Aidenix → IF → Gmail / No-op](./docs/screenshot2.png)

```
Trigger ─▶ Aidenix (Business Fit) ─▶ IF (fit_score_pct ≥ 70) ─▶ Gmail (send)
                                                                  └▶ No-op (skip)
```

Score every lead, send only to those above your threshold, drop the rest. Swap the manual trigger for a Schedule or Webhook in production.

### 2. Webhook → Real-time enrichment for CRM

```
Webhook (CRM "new lead") ─▶ Aidenix ─▶ HTTP Request (PATCH /crm/leads/{{id}})
```

Push fit score and personalized copy back into HubSpot / Pipedrive in seconds.

### 3. LinkedIn slug enrichment from form fills

```
Typeform Trigger ─▶ Aidenix (Query = ={{ $json.linkedin_url | extractSlug }}) ─▶ Slack (#sales)
```

Notify sales the moment a high-fit lead fills out a form.

## Error handling

The node maps Aidenix's HTTP responses into n8n's standard error flow:

| Code | Meaning                              | Node behavior                                                                  |
| ---- | ------------------------------------ | ------------------------------------------------------------------------------ |
| 200  | Success                              | Body returned as-is.                                                           |
| 409  | `in_progress` — still computing      | **Auto-retry** with the same `Idempotency-Key`.                                |
| 504  | Timeout                              | **Auto-retry** with the same `Idempotency-Key`.                                |
| 422  | Body mismatch on a reused key        | Raised as `NodeApiError`.                                                       |
| 451  | Contact opted out / unavailable      | Raised as `NodeApiError`.                                                       |
| 402  | Quota exhausted                      | Raised as `NodeApiError`. Top up in the Aidenix dashboard.                      |
| 401  | Invalid or revoked token             | Raised as `NodeApiError`. Re-issue the token.                                   |

Enable **Continue On Fail** on the node to push errored items into the success branch as `{ error, query, idempotencyKey }` — useful for partial-success batch workflows.

## Idempotency & retries

The Aidenix API uses `Idempotency-Key` to deduplicate expensive AI runs. By default this node generates a deterministic key from `workflowId:executionId:itemIndex:query`, which means:

- **Re-running a failed execution** reuses the previously-computed result for free.
- **Running the same workflow on the same lead in a new execution** generates a *new* key — you'll get a fresh computation. This is usually what you want, since context (your ICP definition) may have changed.

To force a single deterministic key across executions (e.g. "score this lead once per day, regardless of how many times the workflow fires"), switch the strategy to **Custom** and supply your own:

```
={{ $json.email + ':' + $now.format('yyyy-MM-dd') }}
```

## Troubleshooting

**The node returns `409 in_progress` even after all retries.**
Increase **Max Retries** or **Retry Delay** in the node options. Large batches can occasionally exceed the default 10×5s window during peak load.

**`402 quota_exhausted`.**
Your plan has run out of credits — top up in the Aidenix dashboard. The node will surface this immediately rather than silently degrading.

**`401 unauthorized` after rotating the token.**
n8n credentials cache. Re-open the credential in n8n, paste the new token, save.

**The score looks wrong / outreach feels generic.**
Open a ticket at [aidenix.com](https://aidenix.com) — fit scoring is tied to your account's ICP definition, which is configured outside n8n.

**Base URL warning in execution logs.**
You've set Base URL to a non-loopback `http://` host. Switch to `https://` — the warning means the API token is being sent in cleartext.

## Compatibility

- **n8n**: tested on 1.x. Uses the v1 `INodeType` API.
- **Node.js**: 18.10+ (matches n8n's `engines` requirement).
- **Aidenix API**: this package is maintained alongside the API by the Aidenix team — versions are kept compatible.

## Resources & support

- **Aidenix** — [aidenix.com](https://aidenix.com)
- **API docs** — [aidenix.com/api](https://aidenix.com/api)
- **n8n community nodes guide** — [docs.n8n.io/integrations/community-nodes](https://docs.n8n.io/integrations/community-nodes/)
- **Issues & feature requests** — [GitHub issues](https://github.com/aidenixai/n8n-nodes-aidenix/issues)
- **Email** — [info@aidenix.com](mailto:info@aidenix.com)

## License

[MIT](./LICENSE.md) © Aidenix

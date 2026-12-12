# Render Background Worker Setup Guide

## Current Status

- **Problem**: Web Service `srv-d65h6gd6ubrc73951l10` exits early because MCP stdio transport is incompatible with Render's Web Service expectations
- **Solution**: Create a Background Worker (not a Web Service)

## Why Background Worker?

MCP servers using stdio transport don't expose HTTP endpoints. They communicate via stdin/stdout, which is perfect for Background Workers but incompatible with Web Services that expect a listening port.

## Manual Setup Steps (Required)

The Render MCP doesn't support creating Background Workers programmatically. You must create it via the dashboard:

### Step 1: Create Background Worker

1. Visit: https://dashboard.render.com/create
2. Click **"Background Worker"**
3. Connect repository:
   - **Git Provider**: GitHub
   - **Repository**: `imarinmed/boond-mcp`
   - **Branch**: `main`
4. Configure:
   - **Name**: `boond-mcp-worker` (or your preference)
   - **Runtime**: Docker (auto-detected from Dockerfile)
   - **Region**: Frankfurt (or your preferred region)
   - **Plan**: Free (or as needed)

### Step 2: Environment Variables

Add these in the dashboard:

```
BOOND_API_TOKEN=your_actual_token_here
# Optional: BOOND_API_URL=https://custom.boondmanager.com/api/1.0
```

### Step 3: Deploy

Click "Create Background Worker"

## Post-Setup (Automated Validation)

Once you provide the new service ID (format: `srv-xxxxxxxxxxxxxxxxxxxxx`), I will:

1. Monitor deploy status until live
2. Verify logs show stable stdio operation
3. Confirm old web service can be safely paused

## Migration Checklist

- [ ] Create Background Worker in Render dashboard
- [ ] Set `BOOND_API_TOKEN` environment variable
- [ ] Provide new service ID for automated validation
- [ ] Pause/delete old Web Service `srv-d65h6gd6ubrc73951l10`

## Notes

- No code changes required - Dockerfile already configured correctly
- Background Worker is the appropriate service type for MCP stdio servers
- Free plan includes 750 hours/month of background worker runtime

## Upstream Boond call budget

Set `BOOND_API_MONTHLY_LIMIT` and `BOOND_API_BUDGET_DIR` together to enforce a
UTC calendar-month cap on real upstream attempts. Set the directory on
persistent storage dedicated to this Boond account and shared by every
process using this cap. The ledger contains numbered reservation files and
survives process restarts. A fresh ledger tracks requests from activation,
so allow for calls already consumed and for direct consumers of the same
Boond account. Use a single deployed instance if the storage is local to
one instance.

`boond_api_usage_get` reads the ledger plus process-local cache and coalescing
counters without calling Boond. Reused dictionary data, health checks and
identical supported report queries use bounded in-memory caching. Set
`BOOND_API_CACHE_READS=false` to diagnose stale reads. Failed provider requests
count as attempts and remain visible to the caller. Use native date and
resource filters and pass known document IDs together to avoid polling and
unnecessary detail calls.

Boond exposes contract salary via resource administrative data. Leave
`BOOND_MCP_COMPENSATION_KEY` unset unless an authorized payroll integration
needs it or an authorized HR integration needs individual leave balances. A
dedicated secret of at least 32 characters opens only the read-only
compensation and leave balance tools over Streamable HTTP. Regular issued keys
retain their existing catalog. Its response is limited to linked contract
IDs, dates and provider-reported monthly salary. It never extrapolates an
annual amount or exports unrelated administrative attributes.

[Boond API documentation](https://doc.boondmanager.com/api-externe/)

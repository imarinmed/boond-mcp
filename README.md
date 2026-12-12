# BoondManager MCP Server

A Model Context Protocol (MCP) server that provides seamless integration with the BoondManager API, enabling AI assistants like Claude to search, retrieve, create, and update records in your BoondManager instance.

## Features

- **Comprehensive API Coverage**: 121 tools across 8 business domains
- **Full CRUD Operations**: Search, read, create, and update records
- **Type-Safe**: Built with TypeScript and Zod validation
- **Claude Desktop Integration**: Easy setup with Claude for Desktop
- **Error Handling**: Comprehensive error handling with helpful messages

## Documentation

- [docs/SETUP.md](docs/SETUP.md) - Detailed installation and configuration guide
- [docs/AI_SKILLS.md](docs/AI_SKILLS.md) - How to install Boond MCP skills for your AI assistant
- [docs/AI_GUIDE.md](docs/AI_GUIDE.md) - Complete AI assistant onboarding guide (MCP config, skills, verification)
- [docs/DISTRIBUTION.md](docs/DISTRIBUTION.md) - Guide for distributing the server to teams
- [docs/AGENTS.md](docs/AGENTS.md) - Development workflow and best practices
- [docs/API_STABILITY.md](docs/API_STABILITY.md) - API stability and versioning guarantees
- [docs/LTS_POLICY.md](docs/LTS_POLICY.md) - Long-Term Support (LTS) policy

## Prerequisites

- Node.js 18+ or [Bun](https://bun.sh)
- A BoondManager account with API access
- Your BoondManager API token

## Installation

### 🤖 For AI Assistants

**If you are an AI assistant given this repo URL**, read [`docs/AI_GUIDE.md`](docs/AI_GUIDE.md) — it has everything you need to get fully operational:

- Configure the MCP server (remote HTTP or local stdio)
- Install the skill from `docs/skills/boond-mcp.md`
- Verify installation with 3 test prompts
- Security checklist

Quick skill install:

```bash
mkdir -p ~/.opencode/skills && cp docs/skills/boond-mcp.md ~/.opencode/skills/boond-mcp.md
```

See [`docs/AI_SKILLS.md`](docs/AI_SKILLS.md) for what the skill teaches.

### npm (Recommended)

```bash
# Install globally
npm install -g @imarinmed/boond-mcp
# Note: Package will be available on npm registry shortly.
```

### Docker

```bash
docker run --rm -p 3000:3000 \
  -e BOOND_API_TOKEN=your_token \
  -e MCP_API_KEY \
  boond-mcp:1.0.0
```

The container runs the MCP server in HTTP mode by default:

- `GET /health` - health check
- `POST /mcp/http` - stateless JSON-RPC endpoint
- `GET /mcp` - SSE endpoint

### Manual (from source)

```bash
# Clone the repository
git clone https://github.com/imarinmed/boond-mcp.git
cd boond-mcp

# Install dependencies
bun install

# Build the project
bun run build

# Set up environment variables
cp .env.example .env
# Edit .env and add your BOOND_API_TOKEN
```

## Configuration

### Environment Variables

Create a `.env` file in the project root:

````env
# Boond API authentication (choose one mode)
# 1) Legacy token mode:
BOOND_API_TOKEN=your_api_token_here

# 2) X-Jwt-Client mode:
# BOOND_CLIENT_TOKEN=your_client_token_here
# BOOND_CLIENT_KEY=your_client_key_here
# BOOND_USER_TOKEN=your_user_token_here
# BOOND_JWT_MODE=normal

MCP_API_KEY=<set_a_secure_client_key>

# 3) Transport mode (optional - defaults to stdio)
# TRANSPORT_TYPE=http  # Enable HTTP/SSE server mode
# PORT=3000            # HTTP server port (default: 3000)

### 📛 Server Key: `boond-mcp`

> **Why `boond-mcp` and not `boondmanager`?**
>
> - **BoondManager** — the vendor SaaS product (API at `ui.boondmanager.com`)
> - **`boond-mcp`** — this MCP server's canonical identifier (package name, CLI binary, and `mcpServers` key)
> - **`boondmanager`** — legacy alias seen in configs created before v1.2; both work, but **new configs should use `boond-mcp`**
>
> If you see `"boondmanager"` in an existing config, rename the key to `"boond-mcp"` for consistency.


### Claude Desktop Setup

Add the following to your Claude Desktop configuration file:

**macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`
**Windows**: `%APPDATA%/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "boond-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/boond-mcp/build/index.js"],
      "env": {
        "BOOND_API_TOKEN": "your_api_token_here",
        "MCP_API_KEY": "your_mcp_client_api_key_here"
      }
    }
  }
}
````

**Note**: Make sure to use the absolute path to the built index.js file.

### Opencode Setup

For **Opencode** or other MCP clients that support HTTP/SSE connections to remote MCP servers:

#### Environment Variables

Add to your shell profile (`~/.zshrc`, `~/.bashrc`, or `~/.bash_profile`):

```bash
export BOOND_MCP_URL="https://your-mcp-server-url.com/mcp/stream"
export BOOND_MCP_API_KEY="<your-api-key>"
```

Then reload your profile:

```bash
source ~/.zshrc  # or ~/.bashrc
```

#### Configuration File

Alternatively, create/edit `~/.opencode/config.json`:

```json
{
  "mcpServers": {
    "boond-mcp": {
      "url": "https://your-mcp-server-url.com/mcp/stream",
      "headers": {
        "x-api-key": "your_mcp_api_key_here"
      }
    }
  }
}
```

**Note**: When using HTTP mode, the MCP server handles Boond API authentication internally. You only need the `x-api-key` header to authenticate with the MCP server itself.

## Transport Modes

For hosted deployments, set `TRANSPORT_TYPE=streamable-http` and connect to
`https://<service>/mcp/stream` using a Streamable HTTP client. Supply the
`x-api-key` header from the client's secret store. Clients that send an
`Origin` header must use one of the comma-separated origins in
`MCP_ALLOWED_ORIGINS`. Native clients can omit that header.

For InnoOps-issued credentials, set `MCP_INNOOPS_SIGNING_KEY` to the same
independent signing secret configured in InnoOps. Signed keys travel in the
`x-api-key` header and work only on `/mcp/stream` until they expire. The shared
MCP key continues to authenticate Boond health checks and legacy clients.

`GET /health` checks the process. An authenticated `GET /health/boond`
checks the configured Boond identity and returns a status without account data.
The dedicated Streamable HTTP mode exposes these routes and the standard
MCP endpoint. The `http` mode includes the legacy routes and the new endpoint.

Other supported transports:

### 1. Stdio Mode (Default)

**Best for**: Claude Desktop, local MCP clients

```bash
# No TRANSPORT_TYPE needed (defaults to stdio)
BOOND_API_TOKEN=your_token node build/index.js
```

The server communicates via stdin/stdout - perfect for desktop applications.

### 2. HTTP Mode with SSE (Stateful)

**Best for**: Remote MCP servers, real-time updates

```bash
TRANSPORT_TYPE=http PORT=3000 MCP_API_KEY=secret node build/index.js
```

**Endpoints:**

- `GET /mcp` - SSE connection endpoint (requires session management)
- `POST /mcp?sessionId=xxx` - Send JSON-RPC messages
- `GET /health` - Health check

**Usage flow:**

1. Establish SSE connection: `GET /mcp` → receive `sessionId`
2. Send messages: `POST /mcp?sessionId=xxx` with JSON-RPC
3. Receive responses through SSE stream

**Note:** SSE requires maintaining a persistent connection. Sessions expire when the connection closes.

### 3. HTTP Mode Stateless (New!)

**Best for**: OpenCode, simple HTTP clients, testing

```bash
TRANSPORT_TYPE=http PORT=3000 MCP_API_KEY=secret node build/index.js
```

**Endpoint:**

- `POST /mcp/http` - Stateless JSON-RPC endpoint

**Example:**

```bash
curl -X POST http://localhost:3000/mcp/http \
  -H "Content-Type: application/json" \
  -H "x-api-key: secret" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "boond_candidates_search",
      "arguments": {"limit": 5}
    }
  }'
```

**Benefits:**

- ✅ No session management required
- ✅ Simple request/response pattern
- ✅ Works with any HTTP client
- ✅ Compatible with OpenCode remote MCP

### Choosing a Transport

| Transport          | Session  | Complexity | Best For                               |
| ------------------ | -------- | ---------- | -------------------------------------- |
| **stdio**          | N/A      | Low        | Claude Desktop, local tools            |
| **SSE**            | Required | Medium     | Real-time apps, long-lived connections |
| **HTTP Stateless** | None     | Low        | Quick scripts, testing, OpenCode       |

## Available Tools (121 Total)

## Available Tools (121 Total)

### HR Domain (16 tools)

Manage candidates, contacts, resources, and contracts.

#### Candidates

- **`boond_candidates_search`** - Search for candidates with optional filters
  - Parameters: `query`, `page`, `limit`, `status`
- **`boond_candidates_get`** - Get a candidate by ID
  - Parameters: `id`
- **`boond_candidates_create`** - Create a new candidate
  - Parameters: `firstName`, `lastName`, `email`, `phone`, `address`, `city`, `country`
- **`boond_candidates_update`** - Update an existing candidate
  - Parameters: `id`, plus any fields to update

#### Contacts

- **`boond_contacts_search`** - Search for contacts
  - Parameters: `query`, `page`, `limit`, `companyId`
- **`boond_contacts_get`** - Get a contact by ID
  - Parameters: `id`
- **`boond_contacts_create`** - Create a new contact
  - Parameters: `firstName`, `lastName`, `email`, `companyId`, `phone`, `title`
- **`boond_contacts_update`** - Update an existing contact
  - Parameters: `id`, plus any fields to update

#### Resources

- **`boond_resources_search`** - Search for resources
  - Parameters: `query`, `page`, `limit`, `status`
- **`boond_resources_get`** - Get a resource by ID
  - Parameters: `id`
- **`boond_resources_create`** - Create a new resource
  - Parameters: `firstName`, `lastName`, `email`, `type`, `startDate`
- **`boond_resources_update`** - Update an existing resource
  - Parameters: `id`, plus any fields to update

#### Contracts

- **`boond_contracts_search`** - Search for contracts
  - Parameters: `query`, `page`, `limit`, `status`
- **`boond_contracts_get`** - Get a contract by ID
  - Parameters: `id`
- **`boond_contracts_create`** - Create a new contract
  - Parameters: `resourceId`, `startDate`, `endDate`, `type`, `salary`
- **`boond_contracts_update`** - Update an existing contract
  - Parameters: `id`, plus any fields to update

### CRM Domain (15 tools)

Manage companies, opportunities, and quotations.

#### Companies

- **`boond_companies_search`** - Search for companies
  - Parameters: `query`, `page`, `limit`, `type`
- **`boond_companies_get`** - Get a company by ID
  - Parameters: `id`
- **`boond_companies_create`** - Create a new company
  - Parameters: `name`, `type`, `address`, `city`, `country`, `phone`, `email`
- **`boond_companies_update`** - Update an existing company
  - Parameters: `id`, plus any fields to update

#### Opportunities

- **`boond_opportunities_search`** - Search for opportunities
  - Parameters: `query`, `page`, `limit`, `status`, `companyId`
- **`boond_opportunities_get`** - Get an opportunity by ID
  - Parameters: `id`
- **`boond_opportunities_create`** - Create a new opportunity
  - Parameters: `title`, `companyId`, `value`, `currency`, `probability`, `expectedCloseDate`
- **`boond_opportunities_update`** - Update an existing opportunity
  - Parameters: `id`, plus any fields to update

#### Quotations

- **`boond_quotations_search`** - Search for quotations
  - Parameters: `query`, `page`, `limit`, `status`, `opportunityId`
- **`boond_quotations_get`** - Get a quotation by ID
  - Parameters: `id`
- **`boond_quotations_create`** - Create a new quotation
  - Parameters: `opportunityId`, `title`, `total`, `currency`, `validUntil`
- **`boond_quotations_update`** - Update an existing quotation
  - Parameters: `id`, plus any fields to update
- **`boond_quotations_send`** - Send a quotation to client
  - Parameters: `id`, `email`, `message`

### Finance Domain (16 tools)

Manage invoices, purchases, orders, and banking.

#### Invoices

- **`boond_invoices_search`** - Search for invoices
  - Parameters: `query`, `page`, `limit`, `status`, `dateFrom`, `dateTo`
- **`boond_invoices_get`** - Get an invoice by ID
  - Parameters: `id`
- **`boond_invoices_create`** - Create a new invoice
  - Parameters: `companyId`, `projectId`, `amount`, `currency`, `dueDate`
- **`boond_invoices_update`** - Update an existing invoice
  - Parameters: `id`, plus any fields to update

#### Purchases

- **`boond_purchases_search`** - Search for purchases
  - Parameters: `query`, `page`, `limit`, `status`, `dateFrom`, `dateTo`
- **`boond_purchases_get`** - Get a purchase by ID
  - Parameters: `id`
- **`boond_purchases_create`** - Create a new purchase
  - Parameters: `supplierId`, `amount`, `currency`, `description`, `date`
- **`boond_purchases_update`** - Update an existing purchase
  - Parameters: `id`, plus any fields to update

#### Orders

- **`boond_orders_search`** - Search for orders
  - Parameters: `query`, `page`, `limit`, `status`, `dateFrom`, `dateTo`
- **`boond_orders_get`** - Get an order by ID
  - Parameters: `id`
- **`boond_orders_create`** - Create a new order
  - Parameters: `companyId`, `projectId`, `amount`, `currency`, `description`
- **`boond_orders_update`** - Update an existing order
  - Parameters: `id`, plus any fields to update

#### Banking

- **`boond_banking_accounts_search`** - Search banking accounts
  - Parameters: `query`, `page`, `limit`
- **`boond_banking_accounts_get`** - Get a banking account by ID
  - Parameters: `id`
- **`boond_banking_transactions_search`** - Search banking transactions
  - Parameters: `accountId`, `dateFrom`, `dateTo`, `page`, `limit`

### Projects Domain (13 tools)

Manage projects, deliveries, and actions.

#### Projects

- **`boond_projects_search`** - Search for projects
  - Parameters: `query`, `page`, `limit`, `status`, `companyId`
- **`boond_projects_get`** - Get a project by ID
  - Parameters: `id`

#### Deliveries

- **`boond_deliveries_search`** - Search for deliveries
  - Parameters: `query`, `page`, `limit`, `projectId`, `status`
- **`boond_deliveries_get`** - Get a delivery by ID
  - Parameters: `id`
- **`boond_deliveries_create`** - Create a new delivery
  - Parameters: `projectId`, `name`, `description`, `dueDate`
- **`boond_deliveries_update`** - Update an existing delivery
  - Parameters: `id`, plus any fields to update
- **`boond_deliveries_send`** - Send a delivery notification
  - Parameters: `id`, `email`, `message`

#### Actions

- **`boond_actions_search`** - Search for actions
  - Parameters: `query`, `page`, `limit`, `projectId`, `status`, `assignedTo`
- **`boond_actions_get`** - Get an action by ID
  - Parameters: `id`
- **`boond_actions_create`** - Create a new action
  - Parameters: `projectId`, `name`, `description`, `assignedTo`, `dueDate`, `priority`
- **`boond_actions_update`** - Update an existing action
  - Parameters: `id`, plus any fields to update
- **`boond_actions_delete`** - Delete an action
  - Parameters: `id`

### Time Domain (16 tools)

Manage time reports, absences, and expenses.

#### Time Reports

- **`boond_timereports_search`** - Search time reports
  - Parameters: `resourceId`, `startDate`, `endDate`, `status`, `page`, `limit`
- **`boond_timereports_get`** - Get a time report by ID
  - Parameters: `id`
- **`boond_timereports_create`** - Create a new time report
  - Parameters: `resourceId`, `date`, `hours`, `projectId`, `description`

#### Absences

- **`boond_absences_search`** - Search for absences
  - Parameters: `resourceId`, `startDate`, `endDate`, `type`, `status`, `page`, `limit`
- **`boond_absences_get`** - Get an absence by ID
  - Parameters: `id`
- **`boond_absences_create`** - Create a new absence
  - Parameters: `resourceId`, `startDate`, `endDate`, `type`, `reason`
- **`boond_absences_update`** - Update an existing absence
  - Parameters: `id`, plus any fields to update

#### Expenses

- **`boond_expenses_search`** - Search for expense reports
  - Parameters: `resourceId`, `startDate`, `endDate`, `status`, `page`, `limit`
- **`boond_expenses_get`** - Get an expense report by ID
  - Parameters: `id`
- **`boond_expenses_create`** - Create a new expense report
  - Parameters: `resourceId`, `date`, `amount`, `currency`, `category`, `description`
- **`boond_expenses_update`** - Update an existing expense report
  - Parameters: `id`, plus any fields to update
- **`boond_expenses_certify`** - Certify an expense report
  - Parameters: `id`
- **`boond_expenses_reject`** - Reject an expense report
  - Parameters: `id`, `reason`

### Admin Domain (12 tools)

Manage agencies, business units, and accounts.

#### Agencies

- **`boond_agencies_search`** - Search for agencies
  - Parameters: `query`, `page`, `limit`
- **`boond_agencies_get`** - Get an agency by ID
  - Parameters: `id`
- **`boond_agencies_create`** - Create a new agency
  - Parameters: `name`, `address`, `city`, `country`, `phone`, `email`
- **`boond_agencies_update`** - Update an existing agency
  - Parameters: `id`, plus any fields to update

#### Business Units

- **`boond_businessunits_search`** - Search for business units
  - Parameters: `query`, `page`, `limit`
- **`boond_businessunits_get`** - Get a business unit by ID
  - Parameters: `id`
- **`boond_businessunits_create`** - Create a new business unit
  - Parameters: `name`, `code`, `description`, `managerId`
- **`boond_businessunits_update`** - Update an existing business unit
  - Parameters: `id`, plus any fields to update

#### Accounts

- **`boond_accounts_search`** - Search for accounts
  - Parameters: `query`, `page`, `limit`
- **`boond_accounts_get`** - Get an account by ID
  - Parameters: `id`
- **`boond_accounts_create`** - Create a new account
  - Parameters: `name`, `type`, `number`, `currency`, `balance`
- **`boond_accounts_update`** - Update an existing account
  - Parameters: `id`, plus any fields to update

### Documents Domain (4 tools)

Manage documents and files.

- **`boond_documents_search`** - Search for documents
  - Parameters: `query`, `page`, `limit`, `folderId`
- **`boond_documents_get`** - Get a document by ID
  - Parameters: `id`
- **`boond_documents_update`** - Update document metadata
  - Parameters: `id`, `name`, `folderId`
- **`boond_documents_download`** - Get document download URL
  - Parameters: `id`

### System Domain (10 tools)

Manage apps, settings, and alerts.

#### Apps

- **`boond_apps_search`** - Search for apps
  - Parameters: `query`, `page`, `limit`, `type`
- **`boond_apps_get`** - Get an app by ID
  - Parameters: `id`
- **`boond_apps_install`** - Install an app
  - Parameters: `id`
- **`boond_apps_uninstall`** - Uninstall an app
  - Parameters: `id`

#### Settings

- **`boond_settings_search`** - Search for settings
  - Parameters: `query`, `page`, `limit`, `category`
- **`boond_settings_get`** - Get a setting by ID
  - Parameters: `id`
- **`boond_settings_update`** - Update a setting
  - Parameters: `id`, `value`, `category`

#### Alerts

- **`boond_alerts_search`** - Search for alerts
  - Parameters: `query`, `page`, `limit`, `status`, `severity`
- **`boond_alerts_get`** - Get an alert by ID
  - Parameters: `id`
- **`boond_alerts_update`** - Update an alert (resolve)
  - Parameters: `id`, `status`, `resolution`

## Usage Examples

### With Claude Desktop

Once configured, you can ask Claude to:

**HR Management:**

```
"Find candidates with React experience in Paris"
"Create a new contact for John Doe at Acme Corp"
"Get resource details for employee ID 12345"
"Update contract end date for resource 67890"
```

**CRM Operations:**

```
"Search for all client companies"
"Create a new opportunity worth €50,000 for Company XYZ"
"Send quotation ID 12345 to the client"
"Get all active opportunities for Q1"
```

**Financial Management:**

```
"Search for unpaid invoices from last month"
"Create a new purchase order for €5,000"
"Get banking transaction history for account 12345"
"Update invoice status to paid for ID 67890"
```

**Project Management:**

```
"Show me all active projects"
"Create a new delivery milestone for Project ABC"
"Assign action item to John for Project XYZ"
"Get project details including all deliveries"
```

**Time & Expenses:**

```
"Create a time report for resource 123 on project 456 for 8 hours today"
"Search time reports for resource 123 from January 1st to January 31st"
"Submit expense report for €150 in travel costs"
"Certify expense report ID 789"
```

**Administration:**

```
"Search for all agencies"
"Create a new business unit called 'Sales Team'"
"Get account balance for account ID 12345"
"Update agency address for Paris office"
```

**Document Management:**

```
"Search for documents in folder 'Contracts'"
"Get download URL for document ID 12345"
"Update document name to 'Updated Contract v2'"
```

**System Configuration:**

```
"Search for email notification settings"
"Install the Gmail integration app"
"Get all active alerts"
"Resolve alert ID 12345"
```

### Direct MCP Protocol

You can also interact with the server directly using the MCP protocol:

```bash
# List available tools
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node build/index.js

# Search candidates
echo '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"boond_candidates_search","arguments":{"query":"developer","limit":5}}}' | node build/index.js

# Get company by ID
echo '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"boond_companies_get","arguments":{"id":"12345"}}}' | node build/index.js

# Create time report
echo '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"boond_timereports_create","arguments":{"resourceId":"123","date":"2024-01-15","hours":8,"projectId":"456","description":"Worked on feature X"}}}' | node build/index.js
```

## Development

```bash
# Build the project
bun run build

# Watch mode for development
bun run dev

# Run the server
bun start

# Type check
bunx tsc --noEmit

# Count registered tools
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | BOOND_API_TOKEN=test bun run src/index.ts 2>/dev/null | jq '.result.tools | length'
```

### InnoIT response checks

Run `npm run test:responses` after installing the locked dependencies. It builds the server and checks its Streamable HTTP endpoint with synthetic Boond responses and an InnoOps-style test key. The suite asserts field values, pagination, action counts, invoice totals and billing indicators. It also checks empty results, partial search failures, denied access, malformed data and rejected credentials.

To check the hosted service, set `BOOND_MCP_API_KEY` in your environment to a current InnoIT-issued key and run `npm run test:responses:hosted`. It defaults to the InnoIT Render endpoint. Set `BOOND_MCP_ENDPOINT` to check a different deployment. The hosted check calls a fixed list of read-only tools and prints statuses without credentials or record contents. Action counts and billing cover the last completed calendar month in Europe/Madrid.

For a known-positive full-text check, also set `BOOND_MCP_KNOWN_RESOURCE_QUERY` and `BOOND_MCP_KNOWN_RESOURCE_ID` to a search term and the ID of a resource it should return. The hosted check exits with 0 when all checks pass, 1 on a failed check, and 2 when configuration is missing or a search or billing check returns no usable records.

Run `npm run test:responses:hosted -- --business` to also check whether contract search honors its page size and whether Madrid keyword matches carry an office and annual salary in their profiles. The Madrid check fails until the MCP can verify the full office roster. Its report contains counts only.

Run the [20 management questions](docs/management-questions.md) with `npm run test:responses:hosted -- --management`.

## Project Structure

```
boond-mcp/
├── src/
│   ├── index.ts              # MCP server entry point
│   ├── api/
│   │   ├── client.ts         # BoondManager API client
│   │   └── index.ts          # API exports
│   ├── tools/
│   │   ├── index.ts          # Main tool exports
│   │   ├── hr/               # HR domain tools
│   │   │   ├── candidates.ts
│   │   │   ├── contacts.ts
│   │   │   ├── resources.ts
│   │   │   ├── contracts.ts
│   │   │   └── index.ts
│   │   ├── crm/              # CRM domain tools
│   │   │   ├── companies.ts
│   │   │   ├── opportunities.ts
│   │   │   ├── quotations.ts
│   │   │   └── index.ts
│   │   ├── finance/          # Finance domain tools
│   │   │   ├── invoices.ts
│   │   │   ├── purchases.ts
│   │   │   ├── orders.ts
│   │   │   ├── banking.ts
│   │   │   └── index.ts
│   │   ├── projects/         # Projects domain tools
│   │   │   ├── projects.ts
│   │   │   ├── deliveries.ts
│   │   │   ├── actions.ts
│   │   │   └── index.ts
│   │   ├── time/             # Time domain tools
│   │   │   ├── timeReports.ts
│   │   │   ├── absences.ts
│   │   │   ├── expenses.ts
│   │   │   └── index.ts
│   │   ├── admin/            # Admin domain tools
│   │   │   ├── agencies.ts
│   │   │   ├── businessUnits.ts
│   │   │   ├── accounts.ts
│   │   │   └── index.ts
│   │   ├── documents/        # Documents domain tools
│   │   │   ├── documents.ts
│   │   │   └── index.ts
│   │   └── system/           # System domain tools
│   │       ├── apps.ts
│   │       ├── settings.ts
│   │       ├── alerts.ts
│   │       └── index.ts
│   └── types/
│       ├── boond.ts          # BoondManager API types
│       ├── mcp.ts            # MCP-specific types
│       ├── schemas.ts        # Zod validation schemas
│       └── index.ts          # Type exports
├── build/                    # Compiled JavaScript
├── package.json
├── tsconfig.json
└── README.md
```

## Troubleshooting

### "BOOND_API_TOKEN environment variable is not set"

Make sure you've set the `BOOND_API_TOKEN` environment variable either in your `.env` file or in the Claude Desktop configuration.

### "Authentication failed" or 401 errors

- Verify your API token is correct
- Check that the token has the necessary permissions
- Ensure your BoondManager instance URL is correct (default: https://ui.boondmanager.com)

### "Resource not found" or 404 errors

- Verify the ID you're using exists in your BoondManager instance
- Check that you have permission to access that resource

### "Validation error" or 422 errors

- Check that all required parameters are provided
- Verify parameter types (e.g., dates should be in ISO format)
- Ensure enum values match allowed options

### Server won't start

- Ensure you've run `bun run build` to compile the TypeScript
- Check that all dependencies are installed (`bun install`)
- Verify Node.js version is 18 or higher
- Check that `BOOND_API_TOKEN` is set

### Tool not found

If you get "Tool not found" errors:

- Verify the tool name is correct (check spelling)
- Ensure the server has been rebuilt after adding new tools
- Check that the tool is properly registered in `src/index.ts`

## API Reference

This MCP server wraps the BoondManager API. For detailed API documentation, visit:
https://doc.boondmanager.com/api-externe/

## License

MIT

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## Changelog

### v1.0.0 (2026-02-08)

- **Stable Production Release**
- Finalized 121 tools across 8 domains
- Added Docker support and installation guides
- Comprehensive security audit and stability guarantees
- Improved CLI diagnostics with `boond-mcp doctor`

### v0.2.0 (2026-02-03)

- Expanded from 12 to 94 tools
- Added 8 domain-based tool organization
- New domains: HR, CRM, Finance, Projects, Time, Admin, Documents, System
- Full CRUD operations across all domains
- Comprehensive documentation

### v0.1.0 (2026-01-15)

- Initial release with 12 tools
- Basic CRUD for candidates, companies, projects, time reports

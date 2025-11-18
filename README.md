# Jira CLI

A powerful command-line tool for interacting with Jira using OAuth 2.0 service account credentials. This standalone tool provides a comprehensive set of commands for managing issues, epics, projects, and more in Jira.

## Features

- 🔐 **OAuth 2.0 Authentication** - Uses service account credentials for secure access
- 📋 **Issue Management** - Create, update, search, and manage issues
- 📦 **Epic Management** - Create and manage epics, link issues to epics
- 🔍 **Advanced Search** - JQL-based search with flexible options
- 📎 **File Attachments** - Attach files to issues
- 💬 **Comments** - Add and list comments on issues
- 🔄 **Transitions** - Move issues through workflow states
- 📥 **Batch Import** - Import multiple issues from JSON files
- 🎨 **Markdown Support** - Convert markdown descriptions to Jira's ADF format
- ⚙️ **Project Discovery** - Discover project metadata, issue types, and fields

## Installation

1. Clone or copy this directory
2. Install dependencies:
   ```bash
   npm install
   ```
3. Make the CLI executable:
   ```bash
   chmod +x jira-cli.js
   ```

## Usage

You can use the Jira CLI in several ways:

### Option 1: Using npm script (recommended for development)
```bash
npm run jira <command>
```

### Option 2: Run directly
```bash
./jira-cli.js <command>
# or
node jira-cli.js <command>
```

### Option 3: Install globally (recommended for regular use)
```bash
npm install -g .
# or use npm link for development
npm link
```

After installing globally, you can use `jira` from anywhere:
```bash
jira <command>
```

### Option 4: Create a symlink
```bash
ln -s $(pwd)/jira-cli.js /usr/local/bin/jira
```

## Setup

Before using the CLI, you need to configure your Jira credentials:

1. **Create an OAuth 2.0 app** at [Atlassian Developer Console](https://developer.atlassian.com/console/myapps/)
2. **Authorize the app** for your Jira instance
3. **Run the setup command** (using one of the usage methods above):
   ```bash
   npm run jira setup
   # or
   ./jira-cli.js setup
   # or (if installed globally)
   jira setup
   ```

Or set environment variables:
```bash
export JIRA_HOST="yourcompany.atlassian.net"
export JIRA_CLIENT_ID="your-client-id"
export JIRA_CLIENT_SECRET="your-client-secret"
```

## Usage

### Configuration

```bash
# Interactive setup
jira setup

# Show current configuration
jira config --show

# Clear configuration
jira config --clear
```

### Testing Connection

```bash
# Test connection
jira test

# Test with debug info
jira test --debug
```

### Projects

```bash
# List all projects
jira project list

# Get project details
jira project get PROJECT_KEY

# Discover project metadata
jira project discover PROJECT_KEY
```

### Issues

```bash
# Get issue details
jira get PROJ-123

# Search issues
jira search "project = PROJ AND status = 'In Progress'"

# Create issue
jira create -p PROJ -t Story -s "My issue" -d "Description"

# Create issue with markdown description
jira create -p PROJ -t Story -s "My issue" --description-file README.md --markdown

# Update issue
jira update PROJ-123 -s "Updated summary"

# Transition issue
jira transition PROJ-123 --to "In Progress"

# List available transitions
jira transition PROJ-123 --list
```

### Epics

```bash
# Create epic
jira epic create --project PROJ --summary "My Epic" --name "Epic Name"

# List epics in project
jira epic list PROJ

# Get epic details
jira epic get PROJ-100

# List issues in epic
jira epic issues PROJ-100

# Add issue to epic
jira epic add-issue PROJ-100 --issue PROJ-123
```

### Comments

```bash
# Add comment
jira comment PROJ-123 --add "This is a comment"

# List comments
jira comment PROJ-123 --list
```

### Attachments

```bash
# Attach file
jira attach PROJ-123 /path/to/file.pdf

# List attachments
jira attachments PROJ-123
```

### Subtasks

```bash
# Create subtask
jira subtask --parent PROJ-123 -s "Subtask summary" -d "Description"
```

### Batch Import

```bash
# Import from JSON file
jira import -f issues.json -p PROJ

# Dry run (preview without creating)
jira import -f issues.json -p PROJ --dry-run
```

Example JSON format:
```json
[
  {
    "projectKey": "PROJ",
    "type": "Story",
    "summary": "Issue title",
    "description": "Issue description",
    "epicKey": "PROJ-100",
    "labels": ["label1", "label2"]
  }
]
```

### Issue Linking

```bash
# Link two issues
jira link PROJ-123 PROJ-456 --type "blocks"
```

### Assignment

```bash
# Assign issue
jira assign PROJ-123 --user account-id-here

# Unassign issue
jira assign PROJ-123
```

## Advanced Features

### Markdown Support

The CLI automatically converts markdown to Jira's ADF (Atlassian Document Format) when:
- Using `--markdown` flag
- Using `--description-file` with a `.md` file

Supported markdown features:
- Headings (# ## ###)
- Bold (**text**)
- Italic (*text*)
- Code (`code`)
- Links ([text](url))
- Lists (ordered and unordered)
- Code blocks (```)
- Horizontal rules (---)

### Project Discovery

The `project discover` command shows:
- Project metadata
- Available issue types
- Epic-related fields
- Custom fields
- Existing epics

This is useful for understanding your Jira project structure before creating issues.

## Configuration Storage

Credentials are stored securely in `~/.jira-cli/config.json` with restrictive permissions (600). The Cloud ID is automatically fetched and cached on first use.

## Error Handling

The CLI provides helpful error messages for common issues:
- Missing or invalid credentials
- OAuth app not authorized
- Missing permissions
- Invalid field configurations

## Examples

### Create a story linked to an epic

```bash
jira create -p PROJ -t Story -s "Implement feature X" \
  --description-file feature.md --markdown \
  --epic PROJ-100 \
  --labels "feature,backend"
```

### Search and transition issues

```bash
# Find all open stories
jira search "project = PROJ AND type = Story AND status = 'To Do'"

# Transition to In Progress
jira transition PROJ-123 --to "In Progress"
```

### Batch create issues

```bash
# Create issues.json with your issues
jira import -f issues.json -p PROJ
```

## Requirements

- Node.js >= 18.0.0
- OAuth 2.0 app configured in Atlassian Developer Console
- OAuth app authorized for your Jira instance

## License

MIT


#!/usr/bin/env node

/**
 * Jira CLI - Interact with Jira using service account credentials
 */

const { Command } = require('commander');
const { getJiraClient } = require('./lib/jira-client.js');
const { getConfig, interactiveSetup, clearConfig, hasConfig, saveCloudId } = require('./lib/config.js');

const program = new Command();

program
  .name('jira')
  .description('Interact with Jira using service account credentials')
  .version('1.0.0');

// Setup command
program
  .command('setup')
  .description('Configure Jira credentials interactively')
  .action(async () => {
    try {
      await interactiveSetup();
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

// Test connection
program
  .command('test')
  .description('Test Jira connection and credentials')
  .option('--debug', 'Show debug information')
  .option('--use-projects', 'Test using projects endpoint instead of user endpoint')
  .action(async (options) => {
    try {
      const client = await getJiraClient();
      console.log('🔍 Testing connection...\n');
      
      if (options.debug) {
        console.log('   Getting access token...');
        const token = await client.getToken();
        console.log(`   Token acquired: ${token.substring(0, 20)}...`);
        console.log(`   Base URL: ${client.baseUrl}\n`);
      }
      
      if (options.useProjects) {
        // Test with projects endpoint
        console.log('   Testing with projects endpoint...\n');
        const projects = await client.getProjects();
        console.log('✅ Connection successful!\n');
        console.log(`   Found ${projects.length} project(s)`);
        if (projects.length > 0) {
          console.log(`   Sample project: ${projects[0].key} - ${projects[0].name}`);
        }
      } else {
        // Try projects first, fallback to user
        try {
          const projects = await client.getProjects();
          console.log('✅ Connection successful (using projects endpoint)!\n');
          console.log(`   Found ${projects.length} project(s)`);
          if (projects.length > 0) {
            console.log(`   Sample project: ${projects[0].key} - ${projects[0].name}`);
          }
        } catch (projectError) {
          // Fallback to user endpoint
          console.log('   Projects endpoint failed, trying user endpoint...\n');
          const user = await client.getCurrentUser();
          console.log('✅ Connection successful (using user endpoint)!\n');
          console.log(`   Account: ${user.displayName}${user.emailAddress ? ` (${user.emailAddress})` : ''}`);
        }
      }
      
      console.log(`   Host: ${client.host}`);
      console.log(`   Client ID: ${client.clientId}`);
      console.log(`   Config source: ${(await getConfig())?.source || 'unknown'}\n`);
    } catch (error) {
      console.error(`❌ Connection failed: ${error.message}\n`);
      if (options.debug) {
        console.error('Full error:', error);
      }
      console.log('💡 Tip: Run "jira setup" to configure credentials\n');
      console.log('💡 Note: Ensure your OAuth app is authorized for your Jira instance\n');
      console.log('💡 Try: jira test --use-projects\n');
      process.exit(1);
    }
  });

// Get issue
program
  .command('get <issueKey>')
  .description('Get issue details by key (e.g., PROJ-123)')
  .option('-f, --fields <fields>', 'Comma-separated list of fields to return', 'summary,status,assignee,description')
  .action(async (issueKey, options) => {
    try {
      const client = await getJiraClient();
      const fields = options.fields.split(',').map(f => f.trim());
      
      const issue = await client.getIssue(issueKey);
      
      console.log(`\n📋 ${issue.key}: ${issue.fields.summary}\n`);
      console.log(`   Status: ${issue.fields.status.name}`);
      if (issue.fields.assignee) {
        console.log(`   Assignee: ${issue.fields.assignee.displayName}`);
      }
      if (issue.fields.description) {
        console.log(`\n   Description:\n   ${issue.fields.description.split('\n').map(l => `   ${l}`).join('\n')}`);
      }
      console.log('');
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

// Search issues
program
  .command('search <jql>')
  .description('Search issues using JQL (Jira Query Language)')
  .option('-l, --limit <number>', 'Maximum number of results', '50')
  .option('-f, --fields <fields>', 'Comma-separated list of fields', 'key,summary,status')
  .action(async (jql, options) => {
    try {
      const client = await getJiraClient();
      
      const fields = options.fields.split(',').map(f => f.trim());
      const results = await client.searchIssues(jql, {
        maxResults: options.limit,
        fields: fields.join(',')
      });
      
      console.log(`\n🔍 Found ${results.total} issue(s)\n`);
      
      if (results.issues.length > 0) {
        results.issues.forEach(issue => {
          const status = issue.fields.status?.name || 'Unknown';
          console.log(`   ${issue.key}: ${issue.fields.summary} [${status}]`);
        });
      }
      console.log('');
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

// Create issue
program
  .command('create')
  .description('Create a new issue')
  .requiredOption('-p, --project <key>', 'Project key')
  .requiredOption('-t, --type <type>', 'Issue type (e.g., Task, Story, Bug)')
  .requiredOption('-s, --summary <summary>', 'Issue summary')
  .option('-d, --description <description>', 'Issue description (text or markdown)')
  .option('--description-file <file>', 'Read description from file (supports markdown)')
  .option('--markdown', 'Treat description as markdown (auto-detected if using --description-file)')
  .option('--epic <epicKey>', 'Link issue to epic by key')
  .option('--assignee <accountId>', 'Assignee account ID')
  .option('--labels <labels>', 'Comma-separated list of labels')
  .option('--components <components>', 'Comma-separated list of component names')
  .option('--priority <priority>', 'Priority name (e.g., Highest, High, Medium, Low, Lowest)')
  .action(async (options) => {
    try {
      const fs = require('fs-extra');
      const client = await getJiraClient();
      
      let description = options.description;
      let isMarkdown = options.markdown;
      
      // Read description from file if provided
      if (options.descriptionFile) {
        if (!(await fs.pathExists(options.descriptionFile))) {
          throw new Error(`Description file not found: ${options.descriptionFile}`);
        }
        description = await fs.readFile(options.descriptionFile, 'utf-8');
        // Auto-detect markdown if file has .md extension
        if (!isMarkdown && options.descriptionFile.endsWith('.md')) {
          isMarkdown = true;
        }
      }
      
      const createOptions = {
        projectKey: options.project,
        issueType: options.type,
        summary: options.summary,
        description: description,
        markdown: isMarkdown,
        epicKey: options.epic,
        assigneeAccountId: options.assignee,
        labels: options.labels ? options.labels.split(',').map(l => l.trim()) : undefined,
        components: options.components ? options.components.split(',').map(c => c.trim()) : undefined,
        priority: options.priority
      };
      
      const result = await client.createIssueWithOptions(createOptions);
      console.log(`\n✅ Issue created: ${result.key}\n`);
      console.log(`   URL: https://${client.host}/browse/${result.key}\n`);
      if (options.epic) {
        console.log(`   Linked to epic: ${options.epic}\n`);
      }
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

// Update issue
program
  .command('update <issueKey>')
  .description('Update an existing issue')
  .option('-s, --summary <summary>', 'Update summary')
  .option('-d, --description <description>', 'Update description')
  .option('--assignee <accountId>', 'Update assignee account ID')
  .action(async (issueKey, options) => {
    try {
      const client = await getJiraClient();
      
      const updateData = {
        fields: {}
      };
      
      if (options.summary) {
        updateData.fields.summary = options.summary;
      }
      
      if (options.description) {
        updateData.fields.description = {
          type: 'doc',
          version: 1,
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: options.description
                }
              ]
            }
          ]
        };
      }
      
      if (options.assignee) {
        updateData.fields.assignee = {
          accountId: options.assignee
        };
      }
      
      if (Object.keys(updateData.fields).length === 0) {
        console.error('❌ Error: No fields to update');
        process.exit(1);
      }
      
      await client.updateIssue(issueKey, updateData);
      console.log(`\n✅ Issue ${issueKey} updated successfully\n`);
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

// Project commands
program
  .command('project')
  .description('Manage projects')
  .argument('[action]', 'Action: list, get, or discover', 'list')
  .argument('[key]', 'Project key or ID (for get/discover actions)')
  .action(async (action, key) => {
    try {
      const client = await getJiraClient();
      
      if (action === 'list') {
        const projects = await client.getProjects();
        console.log(`\n📁 Found ${projects.length} project(s)\n`);
        projects.forEach(project => {
          console.log(`   ${project.key}: ${project.name}`);
          if (project.description) {
            console.log(`      ${project.description}`);
          }
        });
        console.log('');
      } else if (action === 'get' && key) {
        const project = await client.getProject(key);
        console.log(`\n📁 Project: ${project.key}\n`);
        console.log(`   Name: ${project.name}`);
        if (project.description) {
          console.log(`   Description: ${project.description}`);
        }
        console.log(`   Project Type: ${project.projectTypeKey}`);
        if (project.lead) {
          console.log(`   Lead: ${project.lead.displayName}`);
        }
        console.log('');
      } else if (action === 'discover' && key) {
        console.log(`\n🔍 Discovering project metadata for ${key}...\n`);
        
        const project = await client.getProject(key);
        console.log(`📁 Project: ${project.key} (${project.name})\n`);
        console.log(`   ID: ${project.id}`);
        console.log(`   Type: ${project.projectTypeKey}\n`);
        
        // Get issue types
        const issueTypes = await client.getIssueTypes(key);
        console.log(`📋 Issue Types (${issueTypes.length}):\n`);
        issueTypes.forEach(it => {
          console.log(`   ${it.name} (ID: ${it.id})`);
          if (it.description) {
            console.log(`      ${it.description}`);
          }
        });
        console.log('');
        
        // Get create metadata for Story type (if exists)
        const storyType = issueTypes.find(it => it.name === 'Story');
        if (storyType) {
          console.log(`🔍 Analyzing fields for Story issue type...\n`);
          try {
            const metadata = await client.getCreateMetadata(key, storyType.id);
            const fields = metadata.projects[0]?.issuetypes[0]?.fields || {};
            
            // Find epic-related fields
            const epicFields = [];
            const customFields = [];
            const standardFields = [];
            
            for (const [fieldId, field] of Object.entries(fields)) {
              const fieldInfo = {
                id: fieldId,
                name: field.name,
                required: field.required || false,
                type: field.schema?.type || 'unknown'
              };
              
              if (fieldId.includes('epic') || field.name?.toLowerCase().includes('epic')) {
                epicFields.push(fieldInfo);
              } else if (fieldId.startsWith('customfield_')) {
                customFields.push(fieldInfo);
              } else {
                standardFields.push(fieldInfo);
              }
            }
            
            if (epicFields.length > 0) {
              console.log(`🎯 Epic Fields:\n`);
              epicFields.forEach(f => {
                console.log(`   ${f.id}: ${f.name} (${f.type}${f.required ? ', required' : ''})`);
              });
              console.log('');
            }
            
            // Show some important custom fields
            const importantCustomFields = customFields.filter(f => 
              f.name?.toLowerCase().includes('acceptance') ||
              f.name?.toLowerCase().includes('criteria') ||
              f.name?.toLowerCase().includes('story point') ||
              f.name?.toLowerCase().includes('estimate')
            );
            
            if (importantCustomFields.length > 0) {
              console.log(`📝 Important Custom Fields:\n`);
              importantCustomFields.forEach(f => {
                console.log(`   ${f.id}: ${f.name} (${f.type}${f.required ? ', required' : ''})`);
              });
              console.log('');
            }
            
            if (customFields.length > 0) {
              console.log(`💡 Found ${customFields.length} custom field(s). Use 'project discover <key> --all-fields' to see all.\n`);
            }
          } catch (error) {
            console.log(`   ⚠️  Could not fetch field metadata: ${error.message}\n`);
          }
        }
        
        // Check existing epics
        try {
          const epics = await client.getProjectEpics(key);
          console.log(`📦 Existing Epics: ${epics.total}\n`);
          if (epics.issues && epics.issues.length > 0) {
            epics.issues.slice(0, 10).forEach(epic => {
              console.log(`   ${epic.key}: ${epic.fields.summary}`);
            });
            if (epics.total > 10) {
              console.log(`   ... and ${epics.total - 10} more`);
            }
          }
          console.log('');
        } catch (error) {
          console.log(`   ⚠️  Could not fetch epics: ${error.message}\n`);
        }
        
      } else {
        console.error('❌ Error: Invalid action or missing project key');
        console.log('   Usage: jira project list');
        console.log('   Usage: jira project get <projectKey>');
        console.log('   Usage: jira project discover <projectKey>');
        process.exit(1);
      }
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

// Epic commands
program
  .command('epic')
  .description('Manage epics')
  .argument('<action>', 'Action: create, get, list, issues, or add-issue')
  .argument('[key]', 'Epic key or project key (depending on action)')
  .option('-p, --project <key>', 'Project key (for create)')
  .option('-s, --summary <summary>', 'Epic summary (for create)')
  .option('-d, --description <description>', 'Epic description (for create)')
  .option('--description-file <file>', 'Read description from file (supports markdown)')
  .option('--markdown', 'Treat description as markdown')
  .option('-n, --name <name>', 'Epic name (for create)')
  .option('--issue <issueKey>', 'Issue key (for add-issue)')
  .action(async (action, key, options) => {
    try {
      const client = await getJiraClient();
      
      if (action === 'create') {
        if (!options.project || !options.summary) {
          console.error('❌ Error: --project and --summary are required for create');
          process.exit(1);
        }
        const fs = require('fs-extra');
        let description = options.description;
        let isMarkdown = false;
        
        // Support description file
        if (options.descriptionFile) {
          if (!(await fs.pathExists(options.descriptionFile))) {
            throw new Error(`Description file not found: ${options.descriptionFile}`);
          }
          description = await fs.readFile(options.descriptionFile, 'utf-8');
          if (options.descriptionFile.endsWith('.md')) {
            isMarkdown = true;
          }
        } else if (options.markdown) {
          isMarkdown = true;
        }
        
        const epic = await client.createEpic(
          options.project, 
          options.summary, 
          description, 
          options.name,
          { markdown: isMarkdown }
        );
        console.log(`\n✅ Epic created: ${epic.key}\n`);
        console.log(`   URL: https://${client.host}/browse/${epic.key}\n`);
      } else if (action === 'get' && key) {
        const epic = await client.getEpic(key);
        console.log(`\n📋 Epic: ${epic.key}\n`);
        console.log(`   Summary: ${epic.fields.summary}`);
        if (epic.fields.status) {
          console.log(`   Status: ${epic.fields.status.name}`);
        }
        if (epic.fields.description) {
          console.log(`   Description: ${epic.fields.description}`);
        }
        console.log('');
      } else if (action === 'list' && key) {
        try {
          const epics = await client.getProjectEpics(key, { maxResults: 100 });
          console.log(`\n📋 Found ${epics.total} epic(s) in project ${key}\n`);
          if (epics.issues && epics.issues.length > 0) {
            epics.issues.forEach(epic => {
              const status = epic.fields.status?.name || 'Unknown';
              const statusId = epic.fields.status?.id || '';
              // Show status name (may be localized) and ID for reference
              const statusDisplay = statusId ? `${status} (${statusId})` : status;
              console.log(`   ${epic.key}: ${epic.fields.summary} [${statusDisplay}]`);
            });
          } else {
            console.log(`   No epics found in project ${key}`);
          }
          console.log('');
        } catch (error) {
          console.error(`\n❌ Error fetching epics: ${error.message}\n`);
          console.log('💡 Try using the search command instead:');
          console.log(`   jira search "project = ${key} AND issuetype = Epic"\n`);
          process.exit(1);
        }
      } else if (action === 'issues' && key) {
        const issues = await client.getEpicIssues(key);
        console.log(`\n📋 Found ${issues.total} issue(s) in epic ${key}\n`);
        issues.issues.forEach(issue => {
          const status = issue.fields.status?.name || 'Unknown';
          console.log(`   ${issue.key}: ${issue.fields.summary} [${status}]`);
        });
        console.log('');
      } else if (action === 'add-issue') {
        if (!key || !options.issue) {
          console.error('❌ Error: Epic key and --issue are required for add-issue');
          process.exit(1);
        }
        await client.addIssueToEpic(options.issue, key);
        console.log(`\n✅ Issue ${options.issue} added to epic ${key}\n`);
      } else {
        console.error('❌ Error: Invalid action or missing arguments');
        console.log('   Usage: jira epic create --project <key> --summary <text>');
        console.log('   Usage: jira epic get <epicKey>');
        console.log('   Usage: jira epic list <projectKey>');
        console.log('   Usage: jira epic issues <epicKey>');
        console.log('   Usage: jira epic add-issue <epicKey> --issue <issueKey>');
        process.exit(1);
      }
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

// Enhanced issue commands
program
  .command('transition <issueKey>')
  .description('Transition an issue to a new status')
  .option('-t, --to <status>', 'Target status name (e.g., "In Progress", "Done")')
  .option('--list', 'List available transitions')
  .action(async (issueKey, options) => {
    try {
      const client = await getJiraClient();
      
      if (options.list) {
        const transitions = await client.getIssueTransitions(issueKey);
        console.log(`\n🔄 Available transitions for ${issueKey}:\n`);
        transitions.transitions.forEach(t => {
          console.log(`   ${t.id}: ${t.name}${t.to ? ` → ${t.to.name}` : ''}`);
        });
        console.log('');
      } else if (options.to) {
        // Get transitions to find the ID
        const transitions = await client.getIssueTransitions(issueKey);
        const transition = transitions.transitions.find(t => 
          t.name.toLowerCase() === options.to.toLowerCase() || 
          t.to?.name?.toLowerCase() === options.to.toLowerCase()
        );
        
        if (!transition) {
          console.error(`❌ Error: Transition "${options.to}" not found`);
          console.log('\nAvailable transitions:');
          transitions.transitions.forEach(t => {
            console.log(`   - ${t.name}`);
          });
          process.exit(1);
        }
        
        await client.transitionIssue(issueKey, transition.id);
        console.log(`\n✅ Issue ${issueKey} transitioned to "${transition.to?.name || options.to}"\n`);
      } else {
        console.error('❌ Error: Either --to or --list is required');
        process.exit(1);
      }
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

program
  .command('comment <issueKey>')
  .description('Add or list comments on an issue')
  .option('-a, --add <text>', 'Add a comment')
  .option('-l, --list', 'List all comments')
  .action(async (issueKey, options) => {
    try {
      const client = await getJiraClient();
      
      if (options.add) {
        const comment = await client.addComment(issueKey, options.add);
        console.log(`\n✅ Comment added to ${issueKey}\n`);
        console.log(`   Author: ${comment.author.displayName}`);
        console.log(`   Created: ${new Date(comment.created).toLocaleString()}\n`);
      } else if (options.list) {
        const comments = await client.getComments(issueKey);
        console.log(`\n💬 Comments on ${issueKey} (${comments.total} total):\n`);
        comments.comments.forEach(comment => {
          console.log(`   ${comment.author.displayName} (${new Date(comment.created).toLocaleString()}):`);
          if (comment.body && typeof comment.body === 'string') {
            console.log(`   ${comment.body.split('\n').map(l => `   ${l}`).join('\n')}`);
          } else if (comment.body && comment.body.content) {
            // Handle ADF format
            const text = extractTextFromADF(comment.body);
            console.log(`   ${text.split('\n').map(l => `   ${l}`).join('\n')}`);
          }
          console.log('');
        });
      } else {
        console.error('❌ Error: Either --add or --list is required');
        process.exit(1);
      }
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

program
  .command('assign <issueKey>')
  .description('Assign or unassign an issue')
  .option('-u, --user <accountId>', 'Assignee account ID (omit to unassign)')
  .action(async (issueKey, options) => {
    try {
      const client = await getJiraClient();
      await client.assignIssue(issueKey, options.user || null);
      if (options.user) {
        console.log(`\n✅ Issue ${issueKey} assigned to ${options.user}\n`);
      } else {
        console.log(`\n✅ Issue ${issueKey} unassigned\n`);
      }
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

program
  .command('link <issueKey1> <issueKey2>')
  .description('Link two issues')
  .option('-t, --type <type>', 'Link type (default: "relates to")', 'relates to')
  .action(async (issueKey1, issueKey2, options) => {
    try {
      const client = await getJiraClient();
      await client.linkIssues(issueKey1, issueKey2, options.type);
      console.log(`\n✅ Linked ${issueKey1} ${options.type} ${issueKey2}\n`);
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

program
  .command('attach <issueKey> <filePath>')
  .description('Attach a file to an issue')
  .action(async (issueKey, filePath) => {
    try {
      const client = await getJiraClient();
      const attachments = await client.attachFile(issueKey, filePath);
      console.log(`\n✅ File attached to ${issueKey}\n`);
      attachments.forEach(attachment => {
        const sizeKB = (attachment.size / 1024).toFixed(2);
        console.log(`   ${attachment.filename} (${sizeKB} KB)`);
        console.log(`   Created: ${new Date(attachment.created).toLocaleString()}`);
      });
      console.log('');
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

program
  .command('attachments <issueKey>')
  .description('List attachments on an issue')
  .action(async (issueKey) => {
    try {
      const client = await getJiraClient();
      const attachments = await client.getAttachments(issueKey);
      
      if (attachments.length === 0) {
        console.log(`\n📎 No attachments on ${issueKey}\n`);
      } else {
        console.log(`\n📎 Attachments on ${issueKey} (${attachments.length} total):\n`);
        attachments.forEach(attachment => {
          const sizeKB = (attachment.size / 1024).toFixed(2);
          const sizeMB = (attachment.size / (1024 * 1024)).toFixed(2);
          const sizeStr = attachment.size > 1024 * 1024 ? `${sizeMB} MB` : `${sizeKB} KB`;
          
          console.log(`   ${attachment.filename}`);
          console.log(`   Size: ${sizeStr}`);
          console.log(`   Author: ${attachment.author.displayName}`);
          console.log(`   Created: ${new Date(attachment.created).toLocaleString()}`);
          if (attachment.content) {
            console.log(`   URL: ${attachment.content}`);
          }
          console.log('');
        });
      }
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

// Subtask commands
program
  .command('subtask')
  .description('Create a subtask')
  .requiredOption('--parent <issueKey>', 'Parent issue key')
  .requiredOption('-s, --summary <summary>', 'Subtask summary')
  .option('-d, --description <description>', 'Subtask description')
  .option('--description-file <file>', 'Read description from file (supports markdown)')
  .option('--markdown', 'Treat description as markdown')
  .action(async (options) => {
    try {
      const fs = require('fs-extra');
      const client = await getJiraClient();
      
      let description = options.description;
      let isMarkdown = options.markdown;
      
      if (options.descriptionFile) {
        if (!(await fs.pathExists(options.descriptionFile))) {
          throw new Error(`Description file not found: ${options.descriptionFile}`);
        }
        description = await fs.readFile(options.descriptionFile, 'utf-8');
        if (options.descriptionFile.endsWith('.md')) {
          isMarkdown = true;
        }
      }
      
      const subtask = await client.createSubtask(
        options.parent,
        options.summary,
        description,
        { markdown: isMarkdown }
      );
      
      console.log(`\n✅ Subtask created: ${subtask.key}\n`);
      console.log(`   Parent: ${options.parent}`);
      console.log(`   URL: https://${client.host}/browse/${subtask.key}\n`);
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

// Batch import command
program
  .command('import')
  .description('Import multiple issues from a JSON file')
  .requiredOption('-f, --file <file>', 'JSON file with issues to import')
  .option('-p, --project <key>', 'Default project key (overrides file)')
  .option('--dry-run', 'Show what would be created without actually creating')
  .action(async (options) => {
    try {
      const fs = require('fs-extra');
      const path = require('path');
      const client = await getJiraClient();
      
      if (!(await fs.pathExists(options.file))) {
        throw new Error(`Import file not found: ${options.file}`);
      }
      
      const importData = await fs.readJson(options.file);
      const issues = Array.isArray(importData) ? importData : (importData.issues || []);
      
      if (issues.length === 0) {
        throw new Error('No issues found in import file');
      }
      
      console.log(`\n📥 Importing ${issues.length} issue(s)...\n`);
      
      if (options.dryRun) {
        console.log('🔍 DRY RUN MODE - No issues will be created\n');
      }
      
      const results = {
        created: [],
        failed: []
      };
      
      for (let i = 0; i < issues.length; i++) {
        const issue = issues[i];
        const issueNum = i + 1;
        
        try {
          // Resolve description file path relative to import file
          let description = issue.description;
          let isMarkdown = issue.markdown || false;
          
          if (issue.descriptionFile) {
            const descPath = path.isAbsolute(issue.descriptionFile) 
              ? issue.descriptionFile 
              : path.join(path.dirname(options.file), issue.descriptionFile);
            
            if (!(await fs.pathExists(descPath))) {
              throw new Error(`Description file not found: ${descPath}`);
            }
            description = await fs.readFile(descPath, 'utf-8');
            if (descPath.endsWith('.md')) {
              isMarkdown = true;
            }
          }
          
          const projectKey = options.project || issue.projectKey || issue.project;
          if (!projectKey) {
            throw new Error('Project key is required (use --project or specify in issue data)');
          }
          
          const createOptions = {
            projectKey: projectKey,
            issueType: issue.type || issue.issueType || 'Story',
            summary: issue.summary || issue.title,
            description: description,
            markdown: isMarkdown,
            epicKey: issue.epicKey || issue.epic,
            assigneeAccountId: issue.assignee || issue.assigneeAccountId,
            labels: issue.labels,
            components: issue.components,
            priority: issue.priority,
            customFields: issue.customFields || {}
          };
          
          if (options.dryRun) {
            console.log(`[${issueNum}/${issues.length}] Would create: ${createOptions.summary}`);
            console.log(`   Type: ${createOptions.issueType}, Project: ${createOptions.projectKey}`);
            if (createOptions.epicKey) {
              console.log(`   Epic: ${createOptions.epicKey}`);
            }
            console.log('');
            results.created.push({ ...createOptions, key: 'DRY-RUN-' + issueNum });
          } else {
            const result = await client.createIssueWithOptions(createOptions);
            console.log(`[${issueNum}/${issues.length}] ✅ Created: ${result.key} - ${createOptions.summary}`);
            results.created.push(result);
          }
        } catch (error) {
          const summary = issue.summary || issue.title || 'Unknown';
          console.error(`[${issueNum}/${issues.length}] ❌ Failed: ${summary}`);
          console.error(`   Error: ${error.message}\n`);
          results.failed.push({ issue, error: error.message });
        }
      }
      
      console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      console.log(`\n📊 Import Summary:\n`);
      console.log(`   ✅ Created: ${results.created.length}`);
      console.log(`   ❌ Failed: ${results.failed.length}`);
      
      if (results.created.length > 0 && !options.dryRun) {
        console.log(`\n   Created issues:`);
        results.created.forEach(result => {
          console.log(`   - ${result.key}: https://${client.host}/browse/${result.key}`);
        });
      }
      
      if (results.failed.length > 0) {
        console.log(`\n   Failed issues:`);
        results.failed.forEach(({ issue, error }) => {
          const summary = issue.summary || issue.title || 'Unknown';
          console.log(`   - ${summary}: ${error}`);
        });
      }
      
      console.log('');
      
      if (results.failed.length > 0) {
        process.exit(1);
      }
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

// Helper function to extract text from ADF (Atlassian Document Format)
function extractTextFromADF(adf) {
  if (!adf || !adf.content) return '';
  let text = '';
  for (const node of adf.content) {
    if (node.type === 'text') {
      text += node.text;
    } else if (node.content) {
      text += extractTextFromADF(node);
    }
    if (node.type === 'paragraph' || node.type === 'hardBreak') {
      text += '\n';
    }
  }
  return text;
}

// Config management
program
  .command('config')
  .description('Manage configuration')
  .option('--show', 'Show current configuration (without sensitive data)')
  .option('--clear', 'Clear stored configuration')
  .option('--set-cloud-id <cloudId>', 'Set Cloud ID in configuration')
  .action(async (options) => {
    try {
      if (options.clear) {
        await clearConfig();
        console.log('✅ Configuration cleared\n');
      } else if (options.setCloudId) {
        await saveCloudId(options.setCloudId);
        console.log(`✅ Cloud ID saved: ${options.setCloudId}\n`);
      } else if (options.show) {
        const config = await getConfig();
        if (config) {
          console.log('\n📋 Current Configuration:\n');
          console.log(`   Host: ${config.host}`);
          console.log(`   Client ID: ${config.clientId}`);
          if (config.cloudId) {
            console.log(`   Cloud ID: ${config.cloudId}`);
          } else {
            console.log(`   Cloud ID: (not set - will be fetched automatically)`);
          }
          console.log(`   Source: ${config.source}\n`);
        } else {
          console.log('⚠️  No configuration found\n');
        }
      } else {
        program.help();
      }
    } catch (error) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
  });

// Parse arguments
program.parse();

// Show help if no command provided
if (!process.argv.slice(2).length) {
  program.outputHelp();
}


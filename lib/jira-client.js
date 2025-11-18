#!/usr/bin/env node

/**
 * Jira client wrapper with smart credential handling
 * Implements singleton pattern to reuse client instance
 */

const { getConfig, interactiveSetup, saveCloudId } = require('./config.js');
const { markdownToADF, textToADF } = require('./markdown-to-adf.js');

let clientInstance = null;
let clientConfig = null;

let accessToken = null;
let tokenExpiry = null;
let cachedCloudId = null;

/**
 * Get OAuth 2.0 access token using client credentials
 * @param {string} clientId - OAuth 2.0 client ID
 * @param {string} clientSecret - OAuth 2.0 client secret
 * @returns {Promise<string>} Access token
 */
async function getAccessToken(clientId, clientSecret) {
  // Check if we have a valid cached token
  if (accessToken && tokenExpiry && Date.now() < tokenExpiry) {
    return accessToken;
  }

  // Request new token using OAuth 2.0 Client Credentials grant
  const response = await fetch('https://auth.atlassian.com/oauth/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
      audience: 'api.atlassian.com'
    })
  });

  if (!response.ok) {
    const errorText = await response.text();
    let errorMessage = `Failed to get access token: ${response.status}`;
    try {
      const errorJson = JSON.parse(errorText);
      errorMessage += ` - ${errorJson.error || errorJson.error_description || errorText}`;
    } catch {
      errorMessage += ` - ${errorText}`;
    }
    throw new Error(errorMessage);
  }

  const tokenData = await response.json();
  
  if (!tokenData.access_token) {
    throw new Error('No access token in response. Response: ' + JSON.stringify(tokenData));
  }
  
  accessToken = tokenData.access_token;
  
  // Set expiry to 5 minutes before actual expiry for safety
  const expiresIn = (tokenData.expires_in || 3600) * 1000; // Convert to milliseconds
  tokenExpiry = Date.now() + expiresIn - (5 * 60 * 1000); // 5 minutes buffer

  return accessToken;
}

/**
 * Get or create Jira client instance
 * @param {Object} options - Optional overrides
 * @param {string} options.host - Jira host override
 * @param {string} options.clientId - Client ID override
 * @param {string} options.clientSecret - Client secret override
 * @returns {Promise<Object>} Jira client instance
 */
async function getJiraClient(options = {}) {
  // If we have a cached client with the same config, return it
  if (clientInstance && clientConfig) {
    const currentConfig = await getConfig();
    if (currentConfig && 
        currentConfig.host === clientConfig.host &&
        currentConfig.clientId === clientConfig.clientId) {
      return clientInstance;
    }
  }

  // Get configuration
  let config = await getConfig();

  // If no config and not in options, try interactive setup
  if (!config && !options.host) {
    console.log('⚠️  No Jira configuration found. Starting setup...\n');
    config = await interactiveSetup();
  }

  // Override with options if provided
  if (options.host) {
    config = {
      ...config,
      host: options.host,
      clientId: options.clientId || config?.clientId,
      clientSecret: options.clientSecret || config?.clientSecret
    };
  }

  if (!config || !config.host || !config.clientId || !config.clientSecret) {
    throw new Error(
      'Jira configuration is incomplete. Please run setup or provide credentials.\n' +
      'You can set environment variables: JIRA_HOST, JIRA_CLIENT_ID, JIRA_CLIENT_SECRET\n' +
      'Or run: jira setup'
    );
  }

  // Normalize host (remove https:// if present, add if missing)
  let host = config.host.trim();
  if (host.startsWith('http://') || host.startsWith('https://')) {
    host = host.replace(/^https?:\/\//, '');
  }

  // Store credentials in closure for token refresh
  const clientId = config.clientId;
  const clientSecret = config.clientSecret;

  // Get initial OAuth 2.0 access token
  const token = await getAccessToken(clientId, clientSecret);

  // Get or fetch Cloud ID (required for service account API calls)
  let cloudId = config.cloudId || cachedCloudId;
  if (!cloudId) {
    // Fetch Cloud ID from accessible-resources endpoint
    try {
      const resourcesResponse = await fetch('https://api.atlassian.com/oauth/token/accessible-resources', {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/json'
        }
      });

      if (!resourcesResponse.ok) {
        throw new Error(`Failed to get accessible resources: ${resourcesResponse.status}`);
      }

      const resources = await resourcesResponse.json();
      // Find resource matching our host
      const resource = resources.find(r => r.url && r.url.includes(host));
      cloudId = resource?.id || resources[0]?.id;

      if (!cloudId) {
        throw new Error('Could not find Cloud ID for this Jira instance');
      }

      // Cache and save Cloud ID for future use
      cachedCloudId = cloudId;
      await saveCloudId(cloudId);
    } catch (error) {
      throw new Error(`Failed to get Cloud ID: ${error.message}\n\n💡 Make sure your OAuth app is authorized for your Jira instance at:\n   https://developer.atlassian.com/console/myapps/`);
    }
  } else {
    cachedCloudId = cloudId;
  }

  // Service accounts must use: https://api.atlassian.com/ex/jira/<cloudId>/rest/api/3/...
  // NOT: https://your-domain.atlassian.net/rest/api/3/...
  const baseUrl = `https://api.atlassian.com/ex/jira/${cloudId}`;

  // Create a simple fetch-based client wrapper
  // This avoids needing a heavy Jira SDK and gives us full control
  const client = {
    baseUrl,
    host: host,
    cloudId: cloudId,
    clientId: clientId,
    
    /**
     * Get current access token (refreshes if needed)
     * @returns {Promise<string>} Access token
     */
    async getToken() {
      return await getAccessToken(clientId, clientSecret);
    },
    
    /**
     * Make an authenticated request to Jira API
     * @param {string} endpoint - API endpoint (e.g., '/rest/api/3/issue/PROJ-123')
     * @param {Object} options - Fetch options
     * @returns {Promise<Response>}
     */
    async request(endpoint, options = {}) {
      const url = endpoint.startsWith('http') ? endpoint : `${baseUrl}${endpoint}`;
      
      // Get fresh token (will use cache if valid)
      const token = await this.getToken();
      
      const headers = {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Accept-Language': 'en', // Request English localization for status names, etc.
        ...options.headers
      };

      const response = await fetch(url, {
        ...options,
        headers
      });

      if (!response.ok) {
        const errorText = await response.text();
        let errorMessage = `Jira API error (${response.status}): ${errorText}`;
        
        try {
          const errorJson = JSON.parse(errorText);
          errorMessage = errorJson.errorMessages?.join(', ') || errorJson.message || errorMessage;
        } catch {
          // Use text as-is if not JSON
        }
        
        // Provide helpful context for common errors
        if (response.status === 401) {
          errorMessage += '\n\n💡 This usually means:\n' +
            '   1. Your OAuth app is not authorized for this Jira instance\n' +
            '   2. The OAuth app lacks required scopes/permissions\n' +
            '   3. The access token is invalid or expired\n\n' +
            '   To authorize your app, visit:\n' +
            '   https://developer.atlassian.com/console/myapps/\n' +
            '   Then click on your app → Authorization → Add site';
        }
        
        throw new Error(errorMessage);
      }

      // Handle empty responses
      const contentType = response.headers.get('content-type');
      if (contentType && contentType.includes('application/json')) {
        const text = await response.text();
        return text ? JSON.parse(text) : null;
      }
      
      return response;
    },

    /**
     * Get issue by key
     * @param {string} issueKey - Issue key (e.g., 'PROJ-123')
     * @returns {Promise<Object>} Issue object
     */
    async getIssue(issueKey) {
      return await this.request(`/rest/api/3/issue/${issueKey}`);
    },

    /**
     * Create issue
     * @param {Object} issueData - Issue data
     * @returns {Promise<Object>} Created issue
     */
    async createIssue(issueData) {
      return await this.request('/rest/api/3/issue', {
        method: 'POST',
        body: JSON.stringify(issueData)
      });
    },

    /**
     * Update issue
     * @param {string} issueKey - Issue key
     * @param {Object} issueData - Update data
     * @returns {Promise<void>}
     */
    async updateIssue(issueKey, issueData) {
      return await this.request(`/rest/api/3/issue/${issueKey}`, {
        method: 'PUT',
        body: JSON.stringify(issueData)
      });
    },

    /**
     * Search issues using JQL
     * @param {string} jql - JQL query
     * @param {Object} options - Search options
     * @returns {Promise<Object>} Search results
     */
    async searchIssues(jql, options = {}) {
      // Use the new /rest/api/3/search/jql endpoint (CHANGE-2046)
      // The old /rest/api/3/search endpoint has been deprecated
      // The new endpoint uses JQL as a query parameter
      const params = new URLSearchParams();
      params.append('jql', jql);
      
      if (options.maxResults) {
        params.append('maxResults', options.maxResults.toString());
      } else {
        params.append('maxResults', '50');
      }
      
      // Request fields - default to key,summary,status if not specified
      let fields = options.fields;
      if (!fields) {
        fields = 'key,summary,status';
      }
      const fieldsArray = Array.isArray(fields) ? fields : fields.split(',').map(f => f.trim());
      params.append('fields', fieldsArray.join(','));
      
      if (options.expand) {
        const expand = Array.isArray(options.expand) ? options.expand : options.expand.split(',');
        params.append('expand', expand.join(','));
      }
      
      // Use the new endpoint: /rest/api/3/search/jql with GET and query parameters
      const response = await this.request(`/rest/api/3/search/jql?${params.toString()}`);
      
      // The new endpoint doesn't return 'total', so we calculate it from the response
      // For pagination, use nextPageToken and isLast
      return {
        ...response,
        total: response.issues ? response.issues.length : 0,
        // Note: The new API uses nextPageToken for pagination instead of startAt
        // To get total count, you may need to paginate through all results
      };
    },

    /**
     * Get current user
     * @returns {Promise<Object>} User object
     */
    async getCurrentUser() {
      return await this.request('/rest/api/3/myself');
    },

    /**
     * Get all projects
     * @param {Object} options - Query options
     * @returns {Promise<Array>} Array of projects
     */
    async getProjects(options = {}) {
      const params = new URLSearchParams(options);
      const query = params.toString();
      return await this.request(`/rest/api/3/project${query ? '?' + query : ''}`);
    },

    /**
     * Get a specific project
     * @param {string} projectKeyOrId - Project key or ID
     * @returns {Promise<Object>} Project object
     */
    async getProject(projectKeyOrId) {
      return await this.request(`/rest/api/3/project/${projectKeyOrId}`);
    },

    /**
     * Get issue transitions
     * @param {string} issueKey - Issue key
     * @returns {Promise<Object>} Transitions object
     */
    async getIssueTransitions(issueKey) {
      return await this.request(`/rest/api/3/issue/${issueKey}/transitions`);
    },

    /**
     * Transition issue
     * @param {string} issueKey - Issue key
     * @param {string} transitionId - Transition ID
     * @param {Object} fields - Optional fields to set during transition
     * @returns {Promise<void>}
     */
    async transitionIssue(issueKey, transitionId, fields = {}) {
      return await this.request(`/rest/api/3/issue/${issueKey}/transitions`, {
        method: 'POST',
        body: JSON.stringify({
          transition: { id: transitionId },
          fields
        })
      });
    },

    /**
     * Add comment to issue
     * @param {string} issueKey - Issue key
     * @param {string} body - Comment body
     * @returns {Promise<Object>} Created comment
     */
    async addComment(issueKey, body) {
      return await this.request(`/rest/api/3/issue/${issueKey}/comment`, {
        method: 'POST',
        body: JSON.stringify({
          body: {
            type: 'doc',
            version: 1,
            content: [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: body
                  }
                ]
              }
            ]
          }
        })
      });
    },

    /**
     * Get issue comments
     * @param {string} issueKey - Issue key
     * @returns {Promise<Object>} Comments object
     */
    async getComments(issueKey) {
      return await this.request(`/rest/api/3/issue/${issueKey}/comment`);
    },

    /**
     * Assign issue
     * @param {string} issueKey - Issue key
     * @param {string} accountId - Assignee account ID (or null to unassign)
     * @returns {Promise<void>}
     */
    async assignIssue(issueKey, accountId) {
      return await this.request(`/rest/api/3/issue/${issueKey}/assignee`, {
        method: 'PUT',
        body: JSON.stringify({
          accountId: accountId || null
        })
      });
    },

    /**
     * Link issues
     * @param {string} inwardIssue - Inward issue key
     * @param {string} outwardIssue - Outward issue key
     * @param {string} linkType - Link type (e.g., 'relates to', 'blocks', 'duplicates')
     * @returns {Promise<void>}
     */
    async linkIssues(inwardIssue, outwardIssue, linkType = 'relates to') {
      return await this.request('/rest/api/3/issueLink', {
        method: 'POST',
        body: JSON.stringify({
          type: { name: linkType },
          inwardIssue: { key: inwardIssue },
          outwardIssue: { key: outwardIssue }
        })
      });
    },

    /**
     * Attach file to issue
     * @param {string} issueKey - Issue key
     * @param {string} filePath - Path to file to attach
     * @returns {Promise<Array>} Array of attachment objects
     */
    async attachFile(issueKey, filePath) {
      const fs = require('fs-extra');
      const path = require('path');
      
      if (!(await fs.pathExists(filePath))) {
        throw new Error(`File not found: ${filePath}`);
      }

      const fileContent = await fs.readFile(filePath);
      const fileName = path.basename(filePath);
      
      // Determine content type based on file extension
      const ext = path.extname(fileName).toLowerCase();
      const contentTypeMap = {
        '.md': 'text/markdown',
        '.feature': 'text/plain',
        '.txt': 'text/plain',
        '.json': 'application/json',
        '.js': 'text/javascript',
        '.ts': 'text/typescript',
        '.php': 'text/x-php',
        '.py': 'text/x-python',
        '.java': 'text/x-java-source',
        '.rb': 'text/x-ruby',
        '.cs': 'text/x-csharp'
      };
      const contentType = contentTypeMap[ext] || 'application/octet-stream';
      
      // Jira attachments API requires multipart/form-data
      const FormData = require('form-data');
      
      const form = new FormData();
      form.append('file', fileContent, {
        filename: fileName,
        contentType: contentType
      });

      const token = await this.getToken();
      const url = `${baseUrl}/rest/api/3/issue/${issueKey}/attachments`;
      
      // Get form headers (includes Content-Type with boundary)
      const formHeaders = form.getHeaders();
      
      // Convert form stream to buffer for Node.js fetch compatibility
      const chunks = [];
      return new Promise((resolve, reject) => {
        form.on('data', (chunk) => {
          // Convert chunk to buffer if it's a string
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        form.on('end', async () => {
          try {
            const formBuffer = Buffer.concat(chunks);
            
            // For multipart/form-data, we need to use the form's headers
            const response = await fetch(url, {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${token}`,
                'Accept': 'application/json',
                'Accept-Language': 'en',
                'X-Atlassian-Token': 'no-check', // Required for attachments
                ...formHeaders // This includes Content-Type with boundary
              },
              body: formBuffer
            });
            
            if (!response.ok) {
              const errorText = await response.text();
              let errorMessage = `Jira API error (${response.status})`;
              
              if (errorText) {
                errorMessage += `: ${errorText}`;
                try {
                  const errorJson = JSON.parse(errorText);
                  if (errorJson.errorMessages && errorJson.errorMessages.length > 0) {
                    errorMessage = `Jira API error (${response.status}): ${errorJson.errorMessages.join(', ')}`;
                  } else if (errorJson.errors && Object.keys(errorJson.errors).length > 0) {
                    const errorDetails = Object.entries(errorJson.errors).map(([key, value]) => `${key}: ${value}`).join(', ');
                    errorMessage = `Jira API error (${response.status}): ${errorDetails}`;
                  } else if (errorJson.message) {
                    errorMessage = `Jira API error (${response.status}): ${errorJson.message}`;
                  }
                } catch {
                  // Use text as-is if not JSON
                  if (errorText.trim()) {
                    errorMessage = `Jira API error (${response.status}): ${errorText}`;
                  }
                }
              } else {
                // Empty response - provide helpful context
                errorMessage += `. Empty response body. This might indicate:`;
                if (response.status === 400) {
                  errorMessage += ` invalid request format, file type not allowed, or file too large`;
                } else if (response.status === 403) {
                  errorMessage += ` insufficient permissions to attach files`;
                } else if (response.status === 413) {
                  errorMessage += ` file size exceeds limit`;
                }
              }
              
              throw new Error(errorMessage);
            }
            
            const result = await response.json();
            resolve(result);
          } catch (error) {
            reject(error);
          }
        });
        form.on('error', reject);
        form.resume(); // Start reading the stream
      });
    },

    /**
     * Get issue attachments
     * @param {string} issueKey - Issue key
     * @returns {Promise<Array>} Array of attachment objects
     */
    async getAttachments(issueKey) {
      const issue = await this.getIssue(issueKey);
      return issue.fields.attachment || [];
    },

    /**
     * Get epic by key
     * @param {string} epicKey - Epic issue key
     * @returns {Promise<Object>} Epic issue object
     */
    async getEpic(epicKey) {
      return await this.getIssue(epicKey);
    },

    /**
     * Get project metadata including issue types and fields
     * @param {string} projectKeyOrId - Project key or ID
     * @returns {Promise<Object>} Project metadata
     */
    async getProjectMetadata(projectKeyOrId) {
      return await this.request(`/rest/api/3/project/${projectKeyOrId}`);
    },

    /**
     * Get issue type metadata for a project
     * @param {string} projectKeyOrId - Project key or ID
     * @returns {Promise<Array>} Array of issue types
     */
    async getIssueTypes(projectKeyOrId) {
      const project = await this.getProjectMetadata(projectKeyOrId);
      return project.issueTypes || [];
    },

    /**
     * Get create metadata for an issue type in a project
     * @param {string} projectKeyOrId - Project key or ID
     * @param {string} issueTypeId - Issue type ID
     * @returns {Promise<Object>} Create metadata
     */
    async getCreateMetadata(projectKeyOrId, issueTypeId) {
      return await this.request(`/rest/api/3/issue/createmeta?projectKeys=${projectKeyOrId}&issuetypeIds=${issueTypeId}&expand=projects.issuetypes.fields`);
    },

    /**
     * Get edit metadata for an issue (fields available for update)
     * @param {string} issueKey - Issue key
     * @returns {Promise<Object>} Edit metadata
     */
    async getEditMetadata(issueKey) {
      return await this.request(`/rest/api/3/issue/${issueKey}/editmeta`);
    },

    /**
     * Get all fields available in Jira
     * @returns {Promise<Array>} Array of field definitions
     */
    async getAllFields() {
      return await this.request('/rest/api/3/field');
    },

    /**
     * Find epic link field ID for a project
     * @param {string} projectKey - Project key
     * @returns {Promise<string|null>} Epic link field ID or null
     */
    async findEpicLinkField(projectKey) {
      try {
        // Get the Story issue type ID dynamically
        const issueTypes = await this.getIssueTypes(projectKey);
        const storyType = issueTypes.find(it => it.name === 'Story');
        
        if (!storyType) {
          return null;
        }
        
        // Try to get metadata for Story issue type
        const metadata = await this.getCreateMetadata(projectKey, storyType.id);
        const fields = metadata.projects[0]?.issuetypes[0]?.fields || {};
        
        // Look for epic link field by name
        for (const [fieldId, field] of Object.entries(fields)) {
          if (field.name && (
            field.name.toLowerCase().includes('epic link') ||
            field.name.toLowerCase() === 'epic link' ||
            field.name.toLowerCase().includes('epiclink')
          )) {
            return fieldId;
          }
        }
        
        // Try the standard Epic Link field ID
        // customfield_10014 is the standard Epic Link field
        if (fields['customfield_10014']) {
          const field = fields['customfield_10014'];
          // Verify it's actually an epic link field by checking the schema or name
          if (field.schema?.custom === 'com.pyxis.greenhopper.jira:gh-epic-link' ||
              field.name?.toLowerCase().includes('epic link')) {
            return 'customfield_10014';
          }
        }
      } catch (error) {
        // If metadata lookup fails, we'll try other methods
      }
      
      // Try to get it from all fields API
      try {
        const allFields = await this.getAllFields();
        const epicLinkField = allFields.find(f => 
          f.name && (
            f.name.toLowerCase() === 'epic link' ||
            f.name.toLowerCase().includes('epic link')
          ) && f.id === 'customfield_10014'
        );
        if (epicLinkField) {
          return epicLinkField.id;
        }
      } catch (error) {
        // Ignore errors
      }
      
      // Try to get it from an existing issue
      try {
        const existingIssues = await this.searchIssues(`project = ${projectKey} AND issuetype = Story`, { maxResults: 1, fields: 'key' });
        if (existingIssues.issues && existingIssues.issues.length > 0) {
          const testIssue = await this.getIssue(existingIssues.issues[0].key);
          // Look for epic-related fields in the actual issue
          for (const [key, value] of Object.entries(testIssue.fields)) {
            if (key.toLowerCase().includes('epic') && value && typeof value === 'object' && 'key' in value) {
              return key;
            }
          }
        }
      } catch (error) {
        // Ignore errors
      }
      
      // Last resort: return the standard epic link field ID
      // customfield_10014 is the standard Epic Link field in most Jira instances
      return 'customfield_10014';
    },

    /**
     * Create epic
     * @param {string} projectKey - Project key
     * @param {string} summary - Epic summary
     * @param {string|Object} description - Epic description (markdown string or ADF object)
     * @param {string} epicName - Epic name (optional)
     * @param {Object} options - Additional options
     * @param {boolean} options.markdown - If true, treat description as markdown
     * @returns {Promise<Object>} Created epic
     */
    async createEpic(projectKey, summary, description = null, epicName = null, options = {}) {
      const issueData = {
        fields: {
          project: { key: projectKey },
          summary: summary,
          issuetype: { name: 'Epic' }
        }
      };

      if (description) {
        if (typeof description === 'string' && options.markdown) {
          issueData.fields.description = markdownToADF(description);
        } else if (typeof description === 'string') {
          issueData.fields.description = textToADF(description);
        } else {
          issueData.fields.description = description; // Assume it's already ADF
        }
      }

      if (epicName) {
        // Try to find the epic name field dynamically
        try {
          // First, get the Epic issue type ID
          const issueTypes = await this.getIssueTypes(projectKey);
          const epicType = issueTypes.find(it => it.name === 'Epic');
          
          if (!epicType) {
            console.warn(`   ⚠️  Epic issue type not found. Skipping epic name.`);
          } else {
            const metadata = await this.getCreateMetadata(projectKey, epicType.id);
            const fields = metadata.projects[0]?.issuetypes[0]?.fields || {};
            let epicNameFieldId = null;
            
            // Look for epic name field by name
            for (const [fieldId, field] of Object.entries(fields)) {
              if (field.name && (
                field.name.toLowerCase().includes('epic name') ||
                field.name.toLowerCase() === 'epic name' ||
                field.name.toLowerCase().includes('epicname')
              )) {
                epicNameFieldId = fieldId;
                break;
              }
            }
            
            // If not found by name, try common field IDs and check if they exist in metadata
            if (!epicNameFieldId) {
              const commonIds = ['customfield_10011', 'customfield_10014', 'customfield_10016'];
              for (const fieldId of commonIds) {
                if (fields[fieldId]) {
                  epicNameFieldId = fieldId;
                  break;
                }
              }
            }
            
            if (epicNameFieldId && fields[epicNameFieldId]) {
              issueData.fields[epicNameFieldId] = epicName;
            } else {
              // If we can't find the epic name field, skip it - summary will be used
              // The epic name might be the same as summary, or the field might not exist
              console.warn(`   ⚠️  Could not find Epic Name field. Epic will be created with summary only.`);
            }
          }
        } catch (error) {
          // If metadata fetch fails, skip epic name - summary will be used
          console.warn(`   ⚠️  Could not fetch epic metadata: ${error.message}. Skipping epic name.`);
        }
      }

      return await this.createIssue(issueData);
    },

    /**
     * Get epics in a project
     * @param {string} projectKey - Project key
     * @param {Object} options - Search options
     * @returns {Promise<Object>} Search results with epics
     */
    async getProjectEpics(projectKey, options = {}) {
      const jql = `project = ${projectKey} AND issuetype = Epic`;
      return await this.searchIssues(jql, {
        maxResults: options.maxResults || 100,
        ...options
      });
    },

    /**
     * Get issues in an epic
     * @param {string} epicKey - Epic key
     * @returns {Promise<Object>} Search results with issues in epic
     */
    async getEpicIssues(epicKey) {
      return await this.searchIssues(`"Epic Link" = ${epicKey}`);
    },

    /**
     * Add issue to epic
     * @param {string} issueKey - Issue key
     * @param {string} epicKey - Epic key
     * @returns {Promise<void>}
     */
    async addIssueToEpic(issueKey, epicKey) {
      // First get the issue to find the project
      const issue = await this.getIssue(issueKey);
      const projectKey = issue.fields.project.key;
      
      let epicFieldId = null;
      
      // Try to get edit metadata to find available fields for update
      try {
        const editMeta = await this.getEditMetadata(issueKey);
        const fields = editMeta.fields || {};
        
        // First, try the Parent field (epics are often parents of stories)
        if (fields['parent']) {
          epicFieldId = 'parent';
        }
        // Otherwise, look for epic link field in edit metadata
        else {
          for (const [fieldId, field] of Object.entries(fields)) {
            if (field.name && (
              field.name.toLowerCase().includes('epic link') ||
              field.name.toLowerCase() === 'epic link' ||
              field.name.toLowerCase().includes('epiclink')
            )) {
              epicFieldId = fieldId;
              break;
            }
          }
        }
      } catch (error) {
        // If edit metadata fails, try other methods
      }
      
      // If still not found, try create metadata
      if (!epicFieldId) {
        try {
          const issueTypes = await this.getIssueTypes(projectKey);
          const storyType = issueTypes.find(it => it.name === 'Story');
          if (storyType) {
            const metadata = await this.getCreateMetadata(projectKey, storyType.id);
            const fields = metadata.projects[0]?.issuetypes[0]?.fields || {};
            if (fields['parent']) {
              epicFieldId = 'parent';
            }
          }
        } catch (error) {
          // Ignore
        }
      }
      
      // Default to parent field if available
      if (!epicFieldId) {
        epicFieldId = 'parent';
      }
      
      // Parent field expects an object with a key property
      const parentValue = { key: typeof epicKey === 'string' ? epicKey : epicKey.key || epicKey };
      
      try {
        return await this.updateIssue(issueKey, {
          fields: {
            [epicFieldId]: parentValue
          }
        });
      } catch (error) {
        // If the error indicates the field is not on the screen, provide helpful guidance
        if (error.message && error.message.includes('not on the appropriate screen')) {
          throw new Error(`Cannot link issue to epic: The ${epicFieldId === 'parent' ? 'Parent' : 'Epic Link'} field is not available on the edit screen for this issue type. Please add it to the edit screen for Story issues in Jira Administration > Issues > Screens.`);
        }
        throw error;
      }
    },

    /**
     * Create issue with enhanced options
     * @param {Object} options - Issue creation options
     * @param {string} options.projectKey - Project key
     * @param {string} options.issueType - Issue type name (e.g., 'Story', 'Task', 'Bug')
     * @param {string} options.summary - Issue summary
     * @param {string|Object} options.description - Description (markdown string or ADF object)
     * @param {string} options.epicKey - Epic key to link to (optional)
     * @param {string} options.assigneeAccountId - Assignee account ID (optional)
     * @param {Array<string>} options.labels - Labels (optional)
     * @param {Array<string>} options.components - Component names (optional)
     * @param {string} options.priority - Priority name (optional)
     * @param {Object} options.customFields - Custom field values (optional)
     * @param {boolean} options.markdown - If true, treat description as markdown
     * @returns {Promise<Object>} Created issue
     */
    async createIssueWithOptions(options) {
      const {
        projectKey,
        issueType,
        summary,
        description,
        epicKey,
        assigneeAccountId,
        labels,
        components,
        priority,
        customFields = {},
        markdown = false
      } = options;

      const issueData = {
        fields: {
          project: { key: projectKey },
          summary: summary,
          issuetype: { name: issueType }
        }
      };

      // Handle description
      if (description) {
        if (typeof description === 'string' && markdown) {
          issueData.fields.description = markdownToADF(description);
        } else if (typeof description === 'string') {
          issueData.fields.description = textToADF(description);
        } else {
          issueData.fields.description = description; // Assume it's already ADF
        }
      }

      // Handle assignee
      if (assigneeAccountId) {
        issueData.fields.assignee = { accountId: assigneeAccountId };
      }

      // Handle labels
      if (labels && labels.length > 0) {
        issueData.fields.labels = labels;
      }

      // Handle components
      if (components && components.length > 0) {
        issueData.fields.components = components.map(name => ({ name }));
      }

      // Handle priority
      if (priority) {
        issueData.fields.priority = { name: priority };
      }

      // Handle custom fields
      Object.assign(issueData.fields, customFields);

      // Link to epic if provided - try to set it during creation first
      if (epicKey) {
        // Try to find parent field in create metadata (epics are often parents of stories)
        try {
          const issueTypes = await this.getIssueTypes(projectKey);
          const targetIssueType = issueTypes.find(it => it.name === issueType);
          if (targetIssueType) {
            const metadata = await this.getCreateMetadata(projectKey, targetIssueType.id);
            const fields = metadata.projects[0]?.issuetypes[0]?.fields || {};
            
            // First try parent field
            if (fields['parent']) {
              issueData.fields.parent = { key: epicKey };
            }
            // Otherwise look for epic link field
            else {
              for (const [fieldId, field] of Object.entries(fields)) {
                if (field.name && (
                  field.name.toLowerCase().includes('epic link') ||
                  field.name.toLowerCase() === 'epic link' ||
                  field.name.toLowerCase().includes('epiclink')
                )) {
                  issueData.fields[fieldId] = epicKey;
                  break;
                }
              }
            }
          }
        } catch (error) {
          // If we can't set it during creation, we'll try to update after
        }
      }

      // Create the issue
      const createdIssue = await this.createIssue(issueData);

      // Link to epic if provided and wasn't set during creation
      if (epicKey && !issueData.fields[Object.keys(issueData.fields).find(k => k.includes('epic'))]) {
        try {
          await this.addIssueToEpic(createdIssue.key, epicKey);
        } catch (error) {
          console.warn(`Warning: Could not link ${createdIssue.key} to epic ${epicKey}: ${error.message}`);
        }
      }

      return createdIssue;
    },

    /**
     * Create subtask
     * @param {string} parentKey - Parent issue key
     * @param {string} summary - Subtask summary
     * @param {string|Object} description - Description (markdown string or ADF object)
     * @param {Object} options - Additional options
     * @param {boolean} options.markdown - If true, treat description as markdown
     * @returns {Promise<Object>} Created subtask
     */
    async createSubtask(parentKey, summary, description = null, options = {}) {
      // Get parent issue to determine project
      const parentIssue = await this.getIssue(parentKey);
      const projectKey = parentIssue.fields.project.key;

      const issueData = {
        fields: {
          project: { key: projectKey },
          summary: summary,
          issuetype: { name: 'Subtask' },
          parent: { key: parentKey }
        }
      };

      if (description) {
        if (typeof description === 'string' && options.markdown) {
          issueData.fields.description = markdownToADF(description);
        } else if (typeof description === 'string') {
          issueData.fields.description = textToADF(description);
        } else {
          issueData.fields.description = description;
        }
      }

      return await this.createIssue(issueData);
    },

    /**
     * Test connection
     * @returns {Promise<boolean>}
     */
    async testConnection() {
      try {
        await this.getCurrentUser();
        return true;
      } catch (error) {
        return false;
      }
    }
  };

  // Cache the client and config
  clientInstance = client;
  clientConfig = {
    host: config.host,
    clientId: config.clientId,
    cloudId: cloudId
  };

  return client;
}

/**
 * Clear cached client instance and tokens (useful for testing or re-authentication)
 */
function clearClient() {
  clientInstance = null;
  clientConfig = null;
  accessToken = null;
  tokenExpiry = null;
  cachedCloudId = null;
}

module.exports = {
  getJiraClient,
  clearClient
};


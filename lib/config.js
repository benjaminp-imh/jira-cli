#!/usr/bin/env node

/**
 * Smart configuration management for Jira CLI
 * Stores credentials securely in user's home directory
 */

const fs = require('fs-extra');
const path = require('path');
const os = require('os');
const readline = require('readline');

const CONFIG_DIR = path.join(os.homedir(), '.jira-cli');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

/**
 * Get configuration from file or environment variables
 * @returns {Promise<Object|null>} Configuration object or null if not configured
 */
async function getConfig() {
  // First, try environment variables (highest priority)
  if (process.env.JIRA_HOST && process.env.JIRA_CLIENT_ID && process.env.JIRA_CLIENT_SECRET) {
    return {
      host: process.env.JIRA_HOST,
      clientId: process.env.JIRA_CLIENT_ID,
      clientSecret: process.env.JIRA_CLIENT_SECRET,
      cloudId: process.env.JIRA_CLOUD_ID || null,
      source: 'environment'
    };
  }

  // Then, try config file
  if (await fs.pathExists(CONFIG_FILE)) {
    try {
      const config = await fs.readJson(CONFIG_FILE);
      return {
        ...config,
        source: 'file'
      };
    } catch (error) {
      throw new Error(`Failed to read config file: ${error.message}`);
    }
  }

  return null;
}

/**
 * Save configuration to file
 * @param {Object} config - Configuration object
 * @param {string} config.host - Jira host (e.g., 'yourcompany.atlassian.net')
 * @param {string} config.clientId - OAuth 2.0 client ID
 * @param {string} config.clientSecret - OAuth 2.0 client secret
 * @param {string} [config.cloudId] - Cloud ID (optional, can be set later)
 */
async function saveConfig(config) {
  await fs.ensureDir(CONFIG_DIR);
  
  // Store only necessary fields
  const configToSave = {
    host: config.host,
    clientId: config.clientId,
    clientSecret: config.clientSecret
  };
  
  // Include cloudId if provided
  if (config.cloudId) {
    configToSave.cloudId = config.cloudId;
  }

  // Set restrictive permissions (owner read/write only)
  await fs.writeJson(CONFIG_FILE, configToSave, { spaces: 2 });
  await fs.chmod(CONFIG_FILE, 0o600);
}

/**
 * Update cloud ID in existing config
 * @param {string} cloudId - Cloud ID to save
 */
async function saveCloudId(cloudId) {
  await fs.ensureDir(CONFIG_DIR);
  
  let config = {};
  if (await fs.pathExists(CONFIG_FILE)) {
    config = await fs.readJson(CONFIG_FILE);
  }
  
  config.cloudId = cloudId;
  
  await fs.writeJson(CONFIG_FILE, config, { spaces: 2 });
  await fs.chmod(CONFIG_FILE, 0o600);
}

/**
 * Interactive setup for first-time configuration
 * @returns {Promise<Object>} Configuration object
 */
async function interactiveSetup() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  const question = (prompt) => {
    return new Promise((resolve) => {
      rl.question(prompt, resolve);
    });
  };

  try {
    console.log('\n🔧 Jira CLI Setup\n');
    console.log('You need OAuth 2.0 credentials (Client ID and Client Secret).');
    console.log('Create an OAuth 2.0 app at:');
    console.log('https://developer.atlassian.com/console/myapps/\n');

    const host = await question('Jira host (e.g., yourcompany.atlassian.net): ');
    if (!host) {
      throw new Error('Host is required');
    }

    const clientId = await question('Client ID: ');
    if (!clientId) {
      throw new Error('Client ID is required');
    }

    const clientSecret = await question('Client Secret: ');
    if (!clientSecret) {
      throw new Error('Client Secret is required');
    }

    const config = {
      host: host.trim(),
      clientId: clientId.trim(),
      clientSecret: clientSecret.trim()
    };

    await saveConfig(config);
    console.log('\n✅ Configuration saved successfully!\n');

    return config;
  } finally {
    rl.close();
  }
}

/**
 * Clear stored configuration
 */
async function clearConfig() {
  if (await fs.pathExists(CONFIG_FILE)) {
    await fs.remove(CONFIG_FILE);
  }
}

/**
 * Check if configuration exists
 * @returns {Promise<boolean>}
 */
async function hasConfig() {
  return await fs.pathExists(CONFIG_FILE) || 
         (process.env.JIRA_HOST && process.env.JIRA_CLIENT_ID && process.env.JIRA_CLIENT_SECRET);
}

module.exports = {
  getConfig,
  saveConfig,
  saveCloudId,
  clearConfig,
  hasConfig,
  interactiveSetup,
  CONFIG_FILE
};


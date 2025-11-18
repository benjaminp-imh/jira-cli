#!/usr/bin/env node

/**
 * Convert Markdown to Jira ADF (Atlassian Document Format)
 * Supports common markdown features for Jira issue descriptions
 */

/**
 * Convert markdown text to Jira ADF format
 * @param {string} markdown - Markdown text
 * @returns {Object} ADF document
 */
function markdownToADF(markdown) {
  if (!markdown || typeof markdown !== 'string') {
    return {
      type: 'doc',
      version: 1,
      content: []
    };
  }

  const lines = markdown.split('\n');
  const content = [];
  let currentParagraph = [];
  let inCodeBlock = false;
  let codeBlockLanguage = '';
  let codeBlockContent = [];
  let inList = false;
  let listItems = [];
  let listType = null; // 'bulletList' or 'orderedList'
  let inHeading = false;
  let headingLevel = 0;
  let headingText = '';

  function flushParagraph() {
    if (currentParagraph.length > 0) {
      content.push({
        type: 'paragraph',
        content: currentParagraph
      });
      currentParagraph = [];
    }
  }

  function flushList() {
    if (listItems.length > 0) {
      content.push({
        type: listType,
        content: listItems
      });
      listItems = [];
      inList = false;
      listType = null;
    }
  }

  function flushCodeBlock() {
    if (codeBlockContent.length > 0) {
      content.push({
        type: 'codeBlock',
        attrs: {
          language: codeBlockLanguage || null
        },
        content: [
          {
            type: 'text',
            text: codeBlockContent.join('\n')
          }
        ]
      });
      codeBlockContent = [];
      codeBlockLanguage = '';
    }
  }

  function flushHeading() {
    if (headingText.trim()) {
      content.push({
        type: 'heading',
        attrs: {
          level: headingLevel
        },
        content: parseInlineFormatting(headingText)
      });
      headingText = '';
      headingLevel = 0;
    }
  }

  function parseInlineFormatting(text) {
    const nodes = [];
    let currentText = '';
    let i = 0;

    while (i < text.length) {
      // Bold: **text** or __text__
      if ((text[i] === '*' && text[i + 1] === '*' && text[i + 2] !== '*') ||
          (text[i] === '_' && text[i + 1] === '_' && text[i + 2] !== '_')) {
        if (currentText) {
          nodes.push({ type: 'text', text: currentText });
          currentText = '';
        }
        const endMarker = text.substring(i, i + 2);
        const endIndex = text.indexOf(endMarker, i + 2);
        if (endIndex !== -1) {
          const boldText = text.substring(i + 2, endIndex);
          nodes.push({
            type: 'text',
            text: boldText,
            marks: [{ type: 'strong' }]
          });
          i = endIndex + 2;
          continue;
        }
      }

      // Italic: *text* or _text_ (but not ** or __)
      if ((text[i] === '*' && text[i + 1] !== '*') ||
          (text[i] === '_' && text[i + 1] !== '_')) {
        if (currentText) {
          nodes.push({ type: 'text', text: currentText });
          currentText = '';
        }
        const endIndex = text.indexOf(text[i], i + 1);
        if (endIndex !== -1) {
          const italicText = text.substring(i + 1, endIndex);
          nodes.push({
            type: 'text',
            text: italicText,
            marks: [{ type: 'em' }]
          });
          i = endIndex + 1;
          continue;
        }
      }

      // Code: `text`
      if (text[i] === '`' && text[i + 1] !== '`') {
        if (currentText) {
          nodes.push({ type: 'text', text: currentText });
          currentText = '';
        }
        const endIndex = text.indexOf('`', i + 1);
        if (endIndex !== -1) {
          const codeText = text.substring(i + 1, endIndex);
          nodes.push({
            type: 'text',
            text: codeText,
            marks: [{ type: 'code' }]
          });
          i = endIndex + 1;
          continue;
        }
      }

      // Link: [text](url)
      if (text[i] === '[') {
        const linkEnd = text.indexOf(']', i + 1);
        if (linkEnd !== -1 && text[linkEnd + 1] === '(') {
          const linkText = text.substring(i + 1, linkEnd);
          const urlStart = linkEnd + 2;
          const urlEnd = text.indexOf(')', urlStart);
          if (urlEnd !== -1) {
            if (currentText) {
              nodes.push({ type: 'text', text: currentText });
              currentText = '';
            }
            const url = text.substring(urlStart, urlEnd);
            nodes.push({
              type: 'text',
              text: linkText,
              marks: [{
                type: 'link',
                attrs: {
                  href: url
                }
              }]
            });
            i = urlEnd + 1;
            continue;
          }
        }
      }

      currentText += text[i];
      i++;
    }

    if (currentText) {
      nodes.push({ type: 'text', text: currentText });
    }

    return nodes.length > 0 ? nodes : [{ type: 'text', text: text }];
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmedLine = line.trim();

    // Code block start/end
    if (trimmedLine.startsWith('```')) {
      if (inCodeBlock) {
        flushCodeBlock();
        inCodeBlock = false;
      } else {
        flushParagraph();
        flushList();
        flushHeading();
        codeBlockLanguage = trimmedLine.substring(3).trim();
        inCodeBlock = true;
      }
      continue;
    }

    if (inCodeBlock) {
      codeBlockContent.push(line);
      continue;
    }

    // Headings: # ## ### etc.
    if (trimmedLine.startsWith('#')) {
      flushParagraph();
      flushList();
      flushHeading();
      
      const match = trimmedLine.match(/^(#+)\s+(.+)$/);
      if (match) {
        headingLevel = Math.min(match[1].length, 6); // Jira supports up to 6 levels
        headingText = match[2];
        inHeading = true;
      }
      continue;
    }

    // Horizontal rule: ---
    if (trimmedLine.match(/^---+$/)) {
      flushParagraph();
      flushList();
      flushHeading();
      content.push({
        type: 'rule'
      });
      continue;
    }

    // Ordered list: 1. or 1)
    const orderedListMatch = trimmedLine.match(/^(\d+)\.\s+(.+)$/);
    if (orderedListMatch) {
      flushParagraph();
      flushHeading();
      if (!inList || listType !== 'orderedList') {
        flushList();
        inList = true;
        listType = 'orderedList';
      }
      listItems.push({
        type: 'listItem',
        content: [{
          type: 'paragraph',
          content: parseInlineFormatting(orderedListMatch[2])
        }]
      });
      continue;
    }

    // Bullet list: - or * or +
    const bulletListMatch = trimmedLine.match(/^[-*+]\s+(.+)$/);
    if (bulletListMatch) {
      flushParagraph();
      flushHeading();
      if (!inList || listType !== 'bulletList') {
        flushList();
        inList = true;
        listType = 'bulletList';
      }
      listItems.push({
        type: 'listItem',
        content: [{
          type: 'paragraph',
          content: parseInlineFormatting(bulletListMatch[1])
        }]
      });
      continue;
    }

    // Empty line
    if (trimmedLine === '') {
      flushParagraph();
      flushList();
      flushHeading();
      continue;
    }

    // Regular paragraph text
    flushHeading();
    if (inList) {
      flushList();
    }
    currentParagraph.push(...parseInlineFormatting(trimmedLine));
    // Add line break if not last line and next line is not empty
    if (i < lines.length - 1 && lines[i + 1].trim() !== '') {
      currentParagraph.push({ type: 'hardBreak' });
    }
  }

  // Flush any remaining content
  flushParagraph();
  flushList();
  flushCodeBlock();
  flushHeading();

  // Ensure at least one paragraph
  if (content.length === 0) {
    content.push({
      type: 'paragraph',
      content: []
    });
  }

  return {
    type: 'doc',
    version: 1,
    content
  };
}

/**
 * Convert simple text to ADF (for backwards compatibility)
 * @param {string} text - Plain text
 * @returns {Object} ADF document
 */
function textToADF(text) {
  if (!text) {
    return {
      type: 'doc',
      version: 1,
      content: []
    };
  }

  // Split by double newlines for paragraphs
  const paragraphs = text.split(/\n\n+/);
  const content = paragraphs.map(para => {
    const lines = para.trim().split('\n');
    const paragraphContent = [];
    
    lines.forEach((line, index) => {
      if (line.trim()) {
        paragraphContent.push({ type: 'text', text: line.trim() });
        if (index < lines.length - 1) {
          paragraphContent.push({ type: 'hardBreak' });
        }
      }
    });

    return {
      type: 'paragraph',
      content: paragraphContent.length > 0 ? paragraphContent : [{ type: 'text', text: '' }]
    };
  }).filter(p => p.content.length > 0 && p.content[0].text !== '');

  if (content.length === 0) {
    content.push({
      type: 'paragraph',
      content: []
    });
  }

  return {
    type: 'doc',
    version: 1,
    content
  };
}

module.exports = {
  markdownToADF,
  textToADF
};


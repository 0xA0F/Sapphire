import React from 'react';

const EMPHASIS_PATTERN = /「([^」]+)」|【([^】]+)】/g;

/**
 * 将文案中的 `「...」` 渲染为主色胶囊高亮，将 `【...】` 渲染为警示色胶囊高亮。
 * 使用纯 React 节点拼接（不使用 dangerouslySetInnerHTML），天然防止 XSS，并完整保留换行符。
 */
export function renderEmphasisText(text: string): React.ReactNode {
  if (!text || (!text.includes('「') && !text.includes('【'))) {
    return text;
  }

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let tokenIndex = 0;
  EMPHASIS_PATTERN.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = EMPHASIS_PATTERN.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    if (match[1] !== undefined) {
      nodes.push(
        <span key={`hl-${tokenIndex++}`} className="ui-hl-token">
          {match[1]}
        </span>,
      );
    } else if (match[2] !== undefined) {
      nodes.push(
        <span key={`hl-${tokenIndex++}`} className="ui-hl-token is-danger">
          {match[2]}
        </span>,
      );
    }

    lastIndex = EMPHASIS_PATTERN.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes.length > 0 ? nodes : text;
}

/** Result from URL validation */
export interface UrlValidationResult {
  valid: boolean;
  error?: string;
  resolvedIp?: string;
  hostname?: string;
}

/** Result from path validation */
export interface PathValidationResult {
  valid: boolean;
  path?: string;
  error?: string;
}

/** MCP text content block */
export type TextBlock = { type: 'text'; text: string };

/** MCP image content block (base64 data) */
export type ImageBlock = { type: 'image'; data: string; mimeType: string };

/** Whether an inline image copy was included in a result, and why not (D5) */
export type InlineInfo = {
  included: boolean;
  reason?: string;
  width?: number;
  height?: number;
  cropped?: boolean;
};

/** Standard MCP tool response */
export interface McpToolResponse {
  /** Required by MCP SDK: CallToolResult extends Result which has an index signature. */
  [key: string]: unknown;
  content: Array<TextBlock | ImageBlock>;
  /** Present on every non-error result of a tool that declares an outputSchema; never on err(). */
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

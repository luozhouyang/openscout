/** Callback the chat hands to a pending approval card. */
export interface ToolApprovalResponse {
  id: string;
  approved: boolean;
  reason?: string;
}

export type ToolApprovalHandler = (response: ToolApprovalResponse) => void | Promise<void>;

export type AttachmentHoverPreview =
  | {
      kind: "image" | "pdf";
      url: string;
      type: string;
    }
  | {
      kind: "text";
      text: string;
      type: string;
    }
  | null;

export type MessageReaderUiState = {
  emojiPickerOpen: boolean;
  isSendingReply: boolean;
  isReplyExpanded: boolean;
  attachmentHoverPreviews: Record<string, AttachmentHoverPreview>;
  loadingAttachmentPreviewKey: string | null;
  showQuote: boolean;
};

export const initialMessageReaderUiState: MessageReaderUiState = {
  emojiPickerOpen: false,
  isSendingReply: false,
  isReplyExpanded: false,
  attachmentHoverPreviews: {},
  loadingAttachmentPreviewKey: null,
  showQuote: false,
};

export type MessageReaderUiAction =
  | { type: "reset" }
  | { type: "patch"; patch: Partial<MessageReaderUiState> }
  | {
      type: "updateAttachmentHoverPreviews";
      updater: (
        current: MessageReaderUiState["attachmentHoverPreviews"],
      ) => MessageReaderUiState["attachmentHoverPreviews"];
    }
  | { type: "clearLoadingAttachmentPreviewKeyIf"; previewKey: string };

export function messageReaderUiReducer(
  state: MessageReaderUiState,
  action: MessageReaderUiAction,
): MessageReaderUiState {
  switch (action.type) {
    case "reset":
      return initialMessageReaderUiState;
    case "patch":
      return { ...state, ...action.patch };
    case "updateAttachmentHoverPreviews":
      return {
        ...state,
        attachmentHoverPreviews: action.updater(state.attachmentHoverPreviews),
      };
    case "clearLoadingAttachmentPreviewKeyIf":
      return {
        ...state,
        loadingAttachmentPreviewKey:
          state.loadingAttachmentPreviewKey === action.previewKey
            ? null
            : state.loadingAttachmentPreviewKey,
      };
    default:
      return state;
  }
}

export type MessageReaderChromeState = {
  labelPopoverOpen: boolean;
  moreActionsOpen: boolean;
  morePopoverOpen: boolean;
  isBodyExpanded: boolean;
  showRawHtmlDialog: boolean;
};

export const initialMessageReaderChromeState: MessageReaderChromeState = {
  labelPopoverOpen: false,
  moreActionsOpen: false,
  morePopoverOpen: false,
  isBodyExpanded: false,
  showRawHtmlDialog: false,
};

export type MessageReaderChromeAction =
  | { type: "patch"; patch: Partial<MessageReaderChromeState> }
  | { type: "toggle"; field: "isBodyExpanded" };

export function messageReaderChromeReducer(
  state: MessageReaderChromeState,
  action: MessageReaderChromeAction,
): MessageReaderChromeState {
  switch (action.type) {
    case "patch":
      return { ...state, ...action.patch };
    case "toggle":
      return { ...state, [action.field]: !state[action.field] };
    default:
      return state;
  }
}

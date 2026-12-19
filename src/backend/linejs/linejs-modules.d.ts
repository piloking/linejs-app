// Type declarations for the linejs sibling checkout.
//
// vite.config.ts aliases @evex-dev/linejs/base etc. to
// ../linejs/packages/linejs sources at bundle time; tsc does not read vite
// aliases, so these ambient modules re-export the real types from the
// checkout. Explicit named re-exports (not `export *`) are required for
// ambient modules to expose members.

declare module "@evex-dev/linejs/base" {
  export { BaseClient, continueRequest } from "../../../linejs/packages/linejs/base/mod.ts";
  export type {
    ClientInit,
    Device,
    FetchLike,
  } from "../../../linejs/packages/linejs/base/mod.ts";
}

declare module "@evex-dev/linejs/service" {
  export { ShopService } from "../../../linejs/packages/linejs/base/service/mod.ts";
}

declare module "@evex-dev/linejs/storage" {
  export { BaseStorage } from "../../../linejs/packages/linejs/base/storage/mod.ts";
  export type { Storage } from "../../../linejs/packages/linejs/base/storage/mod.ts";
}

declare module "@evex-dev/linejs-types" {
  export type {
    Chat,
    Contact,
    ContentType,
    ExtendedMessageBox,
    GetContactV3Response,
    Message,
    MessageReactionType,
    MIDType,
    Operation,
    Profile,
    Reaction,
    Square,
    SquareChat,
    SquareChatStatus,
    SquareEvent,
    SquareMember,
    SquareMessage,
  } from "../../../linejs/packages/types/line_types.ts";
}

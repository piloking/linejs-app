// Type declarations for the linejs sibling checkout.
//
// vite.config.ts aliases @evex-dev/linejs/base etc. to the vendored
// browser-standard linejs (vendor/linejs) at bundle time; tsc does not read vite
// aliases, so these ambient modules re-export the real types from the
// checkout. Explicit named re-exports (not `export *`) are required for
// ambient modules to expose members.

declare module "@evex-dev/linejs/base" {
  export { BaseClient, continueRequest, Timeline } from "../../../vendor/linejs/base/mod.ts";
  export type {
    ClientInit,
    Device,
    FetchLike,
    NoteComment,
    NotePost,
  } from "../../../vendor/linejs/base/mod.ts";
}

declare module "@evex-dev/linejs/service" {
  export { MoaService, ShopService } from "../../../vendor/linejs/base/service/mod.ts";
}

declare module "@evex-dev/linejs/storage" {
  export { BaseStorage } from "../../../vendor/linejs/base/storage/mod.ts";
  export type { Storage } from "../../../vendor/linejs/base/storage/mod.ts";
}

declare module "@evex-dev/linejs-types" {
  export type {
    Chat,
    ChatRoomAnnouncement,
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
    SquareChatAnnouncement,
    SquareChatStatus,
    SquareEvent,
    SquareMember,
    SquareMessage,
  } from "../../../vendor/linejs/types/line_types.ts";
}

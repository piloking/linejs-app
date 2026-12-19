"use strict";
async function apply() {
  const opts = await lineext.optionsApi.getAll();
  await lineext.ui.setTabsVisibility({
    friends: opts.showFriends !== false,
    chats: opts.showChats !== false,
    squares: opts.showSquares !== false,
    addFriend: opts.showAddFriend !== false,
  });
}
lineext.on("options.changed", apply);
lineext.ready().then(apply);

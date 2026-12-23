'use strict';
const { BODY_MAX } = require('./note-kinds.cjs');

function validCaption(text) {
  return typeof text === 'string' && text.length <= BODY_MAX && !/[<>\0\p{Cs}]/u.test(text);
}

// 两处边界都核对回执。只改板图的墙备注不能推进行版，原文重交不能推进任一版本。
function matchesCaption(data, owner, input, changed) {
  const { assetId, workDate, noteId, labelText, baseRow, captionVersion } = input;
  if (data?.ok !== true || data.ownerId !== owner || data.assetId !== assetId ||
      data.workDate !== workDate || data.noteId !== noteId || data.labelText !== labelText) return false;
  const delta = data.captionVersion - captionVersion;
  return (delta === 0 || delta === 1) && (changed === undefined || delta === Number(changed)) &&
    data.captionVersion === captionVersion + delta && data.rowVersion === baseRow + (noteId === null ? delta : 0);
}

module.exports = { validCaption, matchesCaption };

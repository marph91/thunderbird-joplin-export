import { DateTime } from "luxon";
import { fetchWithTimeout, generateUrl, getSetting } from "./common";

declare const browser: any;
declare const messenger: any;

//////////////////////////////////////////////////
// Export by menu button
//////////////////////////////////////////////////

async function handleMenuButton(tab: { id: number }, _info: any) {
  console.debug("[Joplin Export] Export via menu button.");
  await getAndProcessMessages(tab, {});
}

//////////////////////////////////////////////////
// Export by context menu
//////////////////////////////////////////////////

// In Manifest V3 the background page can be terminated and restarted. Menu
// entries aren't unregistered on termination, so the recreation fails. That
// error is expected and ignored.
browser.menus.create(
  {
    id: "export_to_joplin",
    title: "Joplin Export",
    // https://developer.thunderbird.net/add-ons/mailextensions/supported-ui-elements#menu-items
    contexts: ["message_list", "page", "frame", "selection"],
  },
  () => {
    const error = browser.runtime.lastError;
    if (error) {
      console.debug(`[Joplin Export] Couldn't create menu entry: ${error}`);
    }
  }
);

async function handleContextMenu(
  info: { menuItemId: string },
  tab: { id: number }
) {
  if (info.menuItemId === "export_to_joplin") {
    console.debug("[Joplin Export] Export via context menu.");
    await getAndProcessMessages(tab, {});
  }
}

//////////////////////////////////////////////////
// Export by hotkey
//////////////////////////////////////////////////

async function handleHotkey(command: string) {
  // Called if hotkey is pressed.

  if (command === "export_to_joplin") {
    console.debug("[Joplin Export] Export via hotkey.");
    // Only the active tab is queried. So the array usually contains exactly
    // one element.
    const [activeTab] = await messenger.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (!activeTab) {
      console.warn("[Joplin Export] No active tab found.");
      return;
    }
    await getAndProcessMessages(activeTab, {});
  }
}

function onlyWhitespace(str: string) {
  return str.trim().length === 0;
}

function renderString(inputString: string, context: { [key: string]: any }) {
  // Replace all occurrences of "{{x}}" in a string.
  // Take the new value from the "context" argument.
  // Leave the string unmodified if the new value isn't in the "context".

  // Don't use a template engine like nunchucks:
  // https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/content_security_policy#valid_examples

  const re = /{{.*?}}/g;
  const matches = inputString.match(re);
  if (!matches) {
    return inputString;
  }

  let renderedString = inputString;
  for (const match of matches) {
    const trimmedMatch = match.slice(2, -2).trim();
    if (!(trimmedMatch in context)) {
      // Don't replace if there is no matching value.
      // It would result in an "undefined" string.
      continue;
    }
    // Use a replacement function, so "$&" and similar patterns in the value
    // aren't interpreted. See:
    // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/replace
    renderedString = renderedString.replace(match, () => context[trimmedMatch]);
  }
  return renderedString;
}

//////////////////////////////////////////////////
// Register content script for selections
//////////////////////////////////////////////////

// In Manifest V3 the background page can be terminated and restarted. The
// scripts are registered already then, so the registration fails. That error
// is expected and ignored.
browser.scripting.messageDisplay.registerScripts([
    {
      id: "selectionHandler",
      js: ["dist/selectionHandler.js"],
    },
  ])
  .catch((e: any) => {
    console.debug(`[Joplin Export] Couldn't register scripts: ${e}`);
  });

async function getSelection(tab: { id: number }, retry: boolean = true) {
  // Abort, if the tab is not displaying a message.
  const displayedMessages = await browser.messageDisplay.getDisplayedMessages(
    tab.id
  );
  if (!displayedMessages.messages.length) {
    return "";
  }

  try {
    // Await the call here, so we can catch connection errors and retry.
    return await browser.tabs.sendMessage(tab.id, {
      action: "getSelection",
    });
  } catch {
    // The error is expected if the content script isn't registered yet.
    // The retry below injects it and tries again.
  }

  if (retry) {
    // Script was not loaded yet, which could happen if the add-on was loaded
    // while the message was already open.
    await messenger.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["dist/selectionHandler.js"],
    });
    // We only retry once.
    return getSelection(tab, false);
  }
  return "";
}

//////////////////////////////////////////////////
// Main export function
//////////////////////////////////////////////////

async function getAndProcessMessages(tab: { id: number }, _info: any) {
  // Called after button is clicked or hotkey is pressed.

  let success = true;
  let notificationIcon = "../images/logo_96_red.png";
  let notificationTitle = "Joplin export failed";
  let notificationMessage;

  // Check for Joplin API token. If it isn't present, we can skip everything else.
  const apiToken = await getSetting("joplinToken");
  if (!apiToken) {
    notificationMessage = "API token missing.";
    success = false;
  } else {
    const messages = await getMessages(tab.id);

    // Process the mails and check for success.
    // Errors are caught for each mail separately, so a single failing mail
    // doesn't abort the export and the failure notification is still shown.
    // The tag id cache is shared between the mails, so each tag is only
    // searched and created once, even though the mails are processed in
    // parallel.
    const tagIdPromises = new Map<string, Promise<string | null>>();
    const results = await Promise.all(
      messages.map(async (mailHeader: any) => {
        try {
          return await processMail(mailHeader, tab, tagIdPromises);
        } catch (e) {
          return `Failed to export mail: ${e}`;
        }
      })
    );
    for (const error of results) {
      if (error) {
        console.error(`[Joplin Export] ${error}`);
        success = false;
      }
    }

    // Prepare the notification text.
    if (success) {
      notificationIcon = "../images/logo_96_blue.png";
      notificationTitle = "Joplin export succeeded";
      notificationMessage =
        results.length == 1
          ? "Exported one email."
          : `Exported ${results.length} emails.`;
    } else {
      notificationMessage = "Please check the developer console.";
    }
  }

  // Emit the notification if configured.
  const showNotifications = await getSetting("joplinShowNotifications");
  if (
    (success && ["always", "onSuccess"].includes(showNotifications)) ||
    (!success && ["always", "onFailure"].includes(showNotifications))
  ) {
    browser.notifications.create({
      type: "basic",
      iconUrl: notificationIcon,
      title: notificationTitle,
      message: notificationMessage,
    });
  }
}

async function unpaginate(page: { id?: string; messages: Array<any> }) {
  // A message list might be paginated. Follow the continuation id, until all
  // messages are fetched.
  let messages = page.messages;

  while (page.id) {
    page = await messenger.messages.continueList(page.id);
    messages.push(...page.messages);
  }
  return messages;
}

async function getMessages(tabId: number) {
  const tab = await browser.tabs.get(tabId);
  let messages;
  switch (tab.type) {
    case "mail":
      messages = await unpaginate(
        await browser.mailTabs.getSelectedMessages(tabId)
      );
      break;
    case "messageDisplay":
      messages = await unpaginate(
        await browser.messageDisplay.getDisplayedMessages(tabId)
      );
      break;
    default:
      console.debug(`Unsupported tab type ${tab.type}.`);
      messages = [];
  }

  const logMessage = `[Joplin Export] Got ${messages.length} emails at tab ${tabId}.`;
  if (messages.length > 0) {
    console.debug(logMessage);
  } else {
    console.warn(logMessage);
  }

  return messages;
}

// Search for a tag and create it, if it doesn't exist yet. Return the tag id
// or null, if the tag can't be resolved.
async function resolveTagId(tag: string): Promise<string | null> {
  // Check whether tag exists already
  let url = await generateUrl("search", [
    `query=${encodeURIComponent(tag)}`,
    "type=tag",
  ]);
  let response = await fetchWithTimeout(url);
  if (!response.ok) {
    console.warn(
      `[Joplin Export] Search for tag failed: ${await response.text()}`
    );
    return null;
  }
  const searchResult = await response.json();
  const matchingTags = searchResult["items"];

  if (matchingTags.length === 1) {
    // Use the id of the existing tag.
    return matchingTags[0]["id"];
  }
  if (matchingTags.length > 1) {
    const matchingTagsString = matchingTags
      .map((e: { id: string; title: string }) => e.title)
      .join(", ");
    console.warn(
      `[Joplin Export] Too many matching tags for "${tag}": ${matchingTagsString}`
    );
    return null;
  }

  // Create a new tag.
  url = await generateUrl("tags");
  response = await fetchWithTimeout(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: tag }),
  });
  if (!response.ok) {
    console.warn(
      `[Joplin Export] Failed to create tag: ${await response.text()}`
    );
    return null;
  }
  const tagInfo = await response.json();
  return tagInfo["id"];
}

// Memoize "resolveTagId", so the same tag is only searched and created once,
// even if multiple mails are exported in parallel.
function getTagId(
  tag: string,
  tagIdPromises: Map<string, Promise<string | null>>
): Promise<string | null> {
  const cached = tagIdPromises.get(tag);
  if (cached) {
    return cached;
  }
  const promise = resolveTagId(tag);
  tagIdPromises.set(tag, promise);
  return promise;
}

type ContentType = "text/html" | "text/plain";
type Mail = { body: string; contentType: ContentType; parts: Array<Mail> };

function getMailContent(mail: Mail, contentType: ContentType, content = "") {
  if (!mail) {
    return content;
  }
  if (mail.body && mail.contentType === contentType) {
    content += mail.body;
  }
  if (mail.parts) {
    for (const part of mail.parts) {
      content = getMailContent(part, contentType, content);
    }
  }
  return content;
}

async function processMail(
  mailHeader: any,
  tab: { id: number },
  tagIdPromises: Map<string, Promise<string | null>> = new Map()
) {
  //////////////////////////////////////////////////
  // Mail content
  //////////////////////////////////////////////////

  // https://webextension-api.thunderbird.net/en/latest/messages.html#messages-messageheader
  if (!mailHeader) {
    return "Mail header is empty";
  }

  // Technically it's possible to export a note without specifying a parent notebook.
  // However, it's rather annoying for the user.
  const parentId = await getSetting("joplinNoteParentFolder");
  if (!parentId) {
    return `Invalid destination notebook: ${parentId}.`;
  }

  // Add a note with the email content
  // Customization
  const regexStringSubject = (await getSetting("joplinSubjectTrimRegex")) || "";
  const regexStringAuthor = (await getSetting("joplinAuthorTrimRegex")) || "";
  const dateFormat = (await getSetting("joplinDateFormat")) || "";
  const trimmedSubject =
    regexStringSubject === ""
      ? mailHeader.subject
      : mailHeader.subject.replace(new RegExp(regexStringSubject), "");
  const trimmedAuthor =
    regexStringAuthor === ""
      ? mailHeader.author
      : mailHeader.author.replace(new RegExp(regexStringAuthor), "");
  const formattedDate =
    dateFormat === ""
      ? mailHeader.date
      : DateTime.fromJSDate(mailHeader.date).toFormat(dateFormat);
  const renderingContext = {
    ...mailHeader,
    subject: trimmedSubject,
    author: trimmedAuthor,
    date: formattedDate,
  };

  // Title
  const titleRendered = renderString(
    (await getSetting("joplinNoteTitleTemplate")) || "",
    renderingContext
  );

  const data: {
    title: string;
    parent_id: string;
    is_todo: number;
    author: string;
    user_created_time: number;
    body?: string;
    body_html?: string;
  } = {
    title: titleRendered,
    parent_id: parentId,
    is_todo: Number(await getSetting("joplinExportAsTodo")),
    author: mailHeader.author,
    user_created_time: mailHeader.date ? mailHeader.date.getTime() : 0,
  };

  // Body
  // If there is selected text, prefer it over the full email.
  const selectedText = await getSelection(tab);
  if (onlyWhitespace(selectedText)) {
    const mailObject = await browser.messages.getFull(mailHeader.id);

    // text/html and text/plain seem to be the only used MIME types for the body.
    const mailBodyHtml = getMailContent(mailObject, "text/html");
    const mailBodyPlain = getMailContent(mailObject, "text/plain");
    if (!mailBodyHtml && !mailBodyPlain) {
      return "Mail body is empty";
    }

    // If the preferred content type doesn't contain data, fall back to the other content type.
    const contentType = await getSetting("joplinNoteFormat");
    if ((contentType === "text/html" && mailBodyHtml) || !mailBodyPlain) {
      console.log("[Joplin Export] Sending complete email in HTML format.");
      data["body_html"] = mailBodyHtml;
    }
    if ((contentType === "text/plain" && mailBodyPlain) || !mailBodyHtml) {
      console.log("[Joplin Export] Sending complete email in plain format.");
      data["body"] = mailBodyPlain;
    }
  } else {
    console.log("[Joplin Export] Sending selection in plain format.");
    data["body"] = selectedText;
  }

  // https://javascript.info/fetch
  let url = await generateUrl("notes", ["fields=id,body"]);
  let response = await fetchWithTimeout(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    return `Failed to create note: ${await response.text()}`;
  }
  let noteInfo = await response.json();

  // Add user defined header info.
  // Do it only here, because we don't need any plain/html switching.
  // Disadvantage is the extra request.
  const renderTemplate = (await getSetting("joplinNoteHeaderTemplate")) || "";
  if (renderTemplate) {
    const headerInfo = renderString(renderTemplate, renderingContext);
    url = await generateUrl(`notes/${noteInfo["id"]}`, ["fields=id,body"]);
    response = await fetchWithTimeout(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: headerInfo + noteInfo["body"] }),
    });
    if (!response.ok) {
      return `Failed to add header info to note: ${await response.text()}`;
    }
    noteInfo = await response.json();
  }

  //////////////////////////////////////////////////
  // Tags
  //////////////////////////////////////////////////

  // User specified tags are stored in a comma separated string.
  const userTagsString = await getSetting("joplinNoteTags");
  let tags = userTagsString ? userTagsString.split(",") : [];

  const includeMailTags = await getSetting("joplinNoteTagsFromEmail");
  if (includeMailTags) {
    // Find each tag key in the mapping and return the corresponding, human readable value.
    const tagMapping = await browser.messages.tags.list();
    const mailTags = mailHeader.tags.map((tagKey: string) => {
      return tagMapping.find((mapping: any) => mapping.key === tagKey).tag;
    });

    tags = tags.concat(mailTags);
  }

  for (const tag of tags) {
    // Strip spaces from tags, since they get stripped inside Joplin anyway. See:
    // https://discourse.joplinapp.org/t/joplin-export-export-emails-from-thunderbird-to-joplin/24792/26
    const strippedTag = tag.trim();

    const tagId = await getTagId(strippedTag, tagIdPromises);
    if (!tagId) {
      continue;
    }

    // attach tag to note
    url = await generateUrl(`tags/${tagId}/notes`);
    response = await fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: noteInfo["id"] }),
    });
    if (!response.ok) {
      console.warn(
        `[Joplin Export] Failed to attach tag to note: ${await response.text()}`
      );
      continue; // not necessary, but added in case of a future refactoring
    }
  }

  //////////////////////////////////////////////////
  // Attachments
  //////////////////////////////////////////////////

  const howToHandleAttachments = await getSetting("joplinAttachments");
  if (howToHandleAttachments === "ignore") {
    return null;
  }

  // https://webextension-api.thunderbird.net/en/latest/messages.html#getattachmentfile-messageid-partname
  const attachments = await browser.messages.listAttachments(mailHeader.id);
  if (attachments && attachments.length != 0) {
    let attachmentString = "\n\n**Attachments**: ";
    for (const attachment of attachments) {
      const attachmentFile = await browser.messages.getAttachmentFile(
        mailHeader.id,
        attachment.partName
      );

      const formData = new FormData();
      formData.append("data", attachmentFile);
      formData.append("props", JSON.stringify({ title: attachment.name }));
      // https://joplinapp.org/api/references/rest_api/#post-resources
      url = await generateUrl("resources");
      response = await fetchWithTimeout(url, {
        method: "POST",
        body: formData,
      });
      if (!response.ok) {
        console.warn(
          `[Joplin Export] Failed to create resource: ${await response.text()}`
        );
        continue;
      }
      const resourceInfo = await response.json();
      attachmentString += `\n[${attachment.name}](:/${resourceInfo["id"]})`;
    }

    // Always operate on body, even if previously used body_html.
    url = await generateUrl(`notes/${noteInfo["id"]}`);
    response = await fetchWithTimeout(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: noteInfo["body"] + attachmentString }),
    });
    if (!response.ok) {
      console.warn(
        `[Joplin Export] Failed to attach resource to note: ${await response.text()}`
      );
    }
  }
  return null;
}

// Three ways to export notes: by menu button, hotkey or context menu.
browser.action.onClicked.addListener(handleMenuButton);
messenger.commands.onCommand.addListener(handleHotkey);
browser.menus.onClicked.addListener(handleContextMenu);

// Only needed for testing.
export {
  getAndProcessMessages,
  handleContextMenu,
  handleHotkey,
  handleMenuButton,
  onlyWhitespace,
  processMail,
  renderString,
};

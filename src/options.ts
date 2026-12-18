import { fetchWithTimeout, generateUrl, getSetting } from "./common";

declare const browser: any;
declare const btnSave: HTMLButtonElement;
declare const btnRefreshNotebooks: HTMLButtonElement;

const default_map: { [key: string]: string | number | boolean } = {
  joplinScheme: "http",
  joplinHost: "127.0.0.1",
  joplinPort: 41184,
  joplinToken: "",
  joplinShowNotifications: "onFailure",
  joplinSubjectTrimRegex: "",
  joplinAuthorTrimRegex: "",
  joplinDateFormat: "D T",
  joplinNoteTitleTemplate: "{{subject}} from {{author}}",
  joplinNoteHeaderTemplate: "",
  joplinNoteFormat: "text/html",
  joplinExportAsTodo: false,
  joplinAttachments: "attach",
  joplinNoteTags: "email",
  joplinNoteTagsFromEmail: true,
};

async function checkJoplinConnection() {
  let url = await generateUrl("ping");
  let response;
  try {
    response = await fetchWithTimeout(url);
  } catch {
    return {
      working: false,
      message:
        "Pinging Joplin failed. Please check that Joplin is running and the webclipper is enabled.",
    };
  }

  const response_text = await response.text();
  if (response_text !== "JoplinClipperServer") {
    return {
      working: false,
      message: `Unexpected ping response "${response_text}". Please check that addon and Joplin versions are matching.`,
    };
  }

  // Ping doesn't care for the token, so we need to check another endpoint.
  url = await generateUrl("folders");
  try {
    response = await fetchWithTimeout(url);
  } catch {
    return {
      working: false,
      message:
        "Fetching folders failed. Please check that Joplin is running and the webclipper is enabled.",
    };
  }
  if (!response.ok) {
    return {
      working: false,
      message: `Unexpected http status "${response.status}". Please check that the configuration is correct.`,
    };
  }

  return { working: true, message: "" };
}

async function updateConnectionStatus() {
  const connectionStatus = document.getElementById(
    "joplinStatus"
  ) as HTMLInputElement;
  const { working, message } = await checkJoplinConnection();
  if (working) {
    connectionStatus.style.color = "blue";
    connectionStatus.value = "working";
  } else {
    connectionStatus.style.color = "red";
    connectionStatus.value = message;
  }

  return working;
}

async function displayUrl() {
  (document.getElementById("joplinUrl") as HTMLInputElement).value =
    (document.getElementById("joplinScheme") as HTMLInputElement).value +
    "://" +
    (document.getElementById("joplinHost") as HTMLInputElement).value +
    ":" +
    (document.getElementById("joplinPort") as HTMLInputElement).value;
}

async function savePrefs() {
  const settings: { [key: string]: string | number | boolean } = {};
  for (const setting in default_map) {
    const element = document.getElementById(setting) as HTMLInputElement;
    if (element.type === "checkbox") {
      settings[setting] = element.checked;
    } else if (typeof default_map[setting] === "number") {
      // Store numbers as numbers and fall back to the default value, if the
      // input isn't a valid number.
      settings[setting] = Number(element.value) || default_map[setting];
    } else {
      settings[setting] = element.value;
    }
  }
  await browser.storage.local.set(settings);

  await displayUrl();

  // The parent notebook can only be set if the connection is functional!
  const working = await updateConnectionStatus();
  if (!working) {
    return;
  }

  await browser.storage.local.set({
    joplinNoteParentFolder: (
      document.getElementById("joplinNoteParentFolder") as HTMLInputElement
    ).value,
  });
}

async function refreshNotebooks() {
  // https://stackoverflow.com/a/8674667/7410886
  type NotebookTree = Array<{
    id: string;
    title: string;
    children: NotebookTree;
  }>;
  function fillNotebookSelect(
    tree: NotebookTree,
    select: HTMLSelectElement,
    indentationLevel = 0
  ) {
    for (const notebook of tree) {
      const opt = document.createElement("option");
      opt.value = notebook.id;
      // Spaces: https://stackoverflow.com/a/17855282/7410886
      opt.text = "\xA0\xA0".repeat(indentationLevel) + " " + notebook.title;
      select.appendChild(opt);

      if (notebook.children) {
        fillNotebookSelect(notebook.children, select, (indentationLevel += 1));
      }
    }
  }
  const url = await generateUrl("folders", ["as_tree=1"]);
  let response;
  try {
    response = await fetchWithTimeout(url);
  } catch (e) {
    console.warn(`[Joplin Export] Failed to fetch notebooks: ${e}`);
    return;
  }
  if (!response.ok) {
    return;
  }
  const notebookTree = await response.json();
  const notebookSelect = document.getElementById(
    "joplinNoteParentFolder"
  ) as HTMLSelectElement;
  // Clear all options before inserting new ones.
  while (notebookSelect.firstChild) {
    notebookSelect.firstChild.remove();
  }
  const opt = document.createElement("option");
  opt.value = "";
  opt.text = "< Select Notebook >";
  notebookSelect.appendChild(opt);
  fillNotebookSelect(notebookTree, notebookSelect);

  // Set notebook if possible
  const parentFolderId = await getSetting("joplinNoteParentFolder");
  if (parentFolderId) {
    notebookSelect.value = parentFolderId;
  }
}

async function initOptions() {
  btnSave.addEventListener("click", savePrefs);
  btnRefreshNotebooks.addEventListener("click", refreshNotebooks);

  // Try to obtain the settings from local storage. If not possible, fall back to the defaults.
  for (const setting in default_map) {
    const currentValue = await getSetting(setting);
    // 'false' is a valid value. Only check for 'null' and 'undefined'.
    const newValue = currentValue != null ? currentValue : default_map[setting];
    await browser.storage.local.set({ [setting]: newValue });
  }

  // Set values of the UI
  for (const setting in default_map) {
    const element = document.getElementById(setting) as HTMLInputElement;
    const value = await getSetting(setting);
    if (element.type === "checkbox") {
      element.checked = value;
    } else {
      element.value = value;
    }
  }

  await displayUrl();

  // The parent notebook can only be set if the connection is functional!
  const working = await updateConnectionStatus();
  if (!working) {
    return;
  }

  await refreshNotebooks();
}

document.addEventListener("DOMContentLoaded", initOptions, { once: true });

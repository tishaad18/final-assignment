/* =========================================================
   DO THIS FIRST
   Deadline triage logic + persistence
========================================================= */

const STORAGE_KEY = "doThisFirst.tasks.v1";
const SETTINGS_KEY = "doThisFirst.settings.v1";

let tasks = loadTasks();
let availableMinutes = loadSettings().availableMinutes || 60;
let refusedIds = new Set();
let sortMode = "priority";
let focusInterval = null;
let focusRemainingSeconds = 0;
let focusPaused = false;
let focusTaskId = null;

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const liveDate = $("#liveDate");
const liveTime = $("#liveTime");
const recommendationCard = $("#recommendationCard");
const recommendationEmpty = $("#recommendationEmpty");
const recTitle = $("#recTitle");
const recUrgency = $("#recUrgency");
const recDue = $("#recDue");
const recEstimate = $("#recEstimate");
const recImportance = $("#recImportance");
const recAvoidance = $("#recAvoidance");
const pressureFill = $("#pressureFill");
const pressureValue = $("#pressureValue");
const recReason = $("#recReason");
const startTaskButton = $("#startTaskButton");
const refuseTaskButton = $("#refuseTaskButton");
const taskDialog = $("#taskDialog");
const taskForm = $("#taskForm");
const deleteTaskButton = $("#deleteTaskButton");
const completedList = $("#completedList");
const completedToggle = $("#completedToggle");
const taskRowTemplate = $("#taskRowTemplate");

function now() {
  return new Date();
}

function loadTasks() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];
  } catch (error) {
    console.warn("Could not read saved tasks.", error);
    return [];
  }
}

function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {};
  } catch {
    return {};
  }
}

function saveTasks(action = "save") {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
  console.log(`[Do This First] ${action}`, tasks);
}

function saveSettings() {
  localStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify({ availableMinutes })
  );
}

function createId() {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function hoursUntil(dateString) {
  return (new Date(dateString).getTime() - Date.now()) / 36e5;
}

/* ---------------------------------------------------------
   PRIORITY MODEL

   45% urgency
   25% importance
   15% avoidance
   15% fit with time currently available
--------------------------------------------------------- */

function scoreTask(task) {
  const hours = hoursUntil(task.due);
  let urgency;

  if (hours <= 0) urgency = 100;
  else if (hours <= 6) urgency = 96;
  else if (hours <= 12) urgency = 90;
  else if (hours <= 24) urgency = 82;
  else if (hours <= 48) urgency = 70;
  else if (hours <= 72) urgency = 58;
  else if (hours <= 168) urgency = 42;
  else if (hours <= 336) urgency = 26;
  else urgency = 14;

  const importance = Number(task.importance) * 20;
  const avoidance = Number(task.avoidance) * 20;

  const estimate = Number(task.estimate);
  let fit;

  if (estimate <= availableMinutes) {
    fit = 100 - Math.max(0, (availableMinutes - estimate) / availableMinutes) * 25;
  } else {
    const ratio = availableMinutes / estimate;
    fit = 25 + ratio * 50;
  }

  const raw =
    urgency * 0.45 +
    importance * 0.25 +
    avoidance * 0.15 +
    fit * 0.15;

  return Math.round(clamp(raw, 0, 100));
}

function urgencyLabel(task) {
  const hours = hoursUntil(task.due);
  if (hours <= 0) return "OVERDUE";
  if (hours <= 12) return "CRITICAL";
  if (hours <= 24) return "TODAY";
  if (hours <= 72) return "SOON";
  if (hours <= 168) return "THIS WEEK";
  return "NOT YET";
}

function duePhrase(task) {
  const due = new Date(task.due);
  const hours = hoursUntil(task.due);

  if (hours <= 0) {
    const overdue = Math.abs(hours);
    if (overdue < 24) return `${Math.max(1, Math.round(overdue))}H OVERDUE`;
    return `${Math.max(1, Math.round(overdue / 24))}D OVERDUE`;
  }

  if (hours < 24) {
    return `IN ${Math.max(1, Math.round(hours))}H`;
  }

  const days = Math.ceil(hours / 24);
  if (days <= 7) return `IN ${days}D`;

  return due.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric"
  }).toUpperCase();
}

function formatEstimate(minutes) {
  minutes = Number(minutes);
  if (minutes < 60) return `${minutes} MIN`;
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours} HR` : `${hours.toFixed(1)} HRS`;
}

function ratingWord(value) {
  const words = ["LOW", "LOW–MID", "MEDIUM", "HIGH", "VERY HIGH"];
  return words[Number(value) - 1];
}

function getRankedIncomplete() {
  return tasks
    .filter((task) => !task.completed)
    .map((task) => ({ ...task, score: scoreTask(task) }))
    .sort((a, b) => {
      if (sortMode === "due") {
        return new Date(a.due) - new Date(b.due);
      }
      return b.score - a.score || new Date(a.due) - new Date(b.due);
    });
}

function getRecommendation() {
  const ranked = getRankedIncomplete();
  return ranked.find((task) => !refusedIds.has(task.id)) || ranked[0] || null;
}

function recommendationReason(task) {
  const hours = hoursUntil(task.due);
  const estimate = Number(task.estimate);
  const fits = estimate <= availableMinutes;

  const pieces = [];

  if (hours <= 0) {
    pieces.push("This is already overdue");
  } else if (hours <= 12) {
    pieces.push("The deadline is extremely close");
  } else if (hours <= 24) {
    pieces.push("It is due within 24 hours");
  } else if (hours <= 72) {
    pieces.push("It is due in the next few days");
  } else {
    pieces.push("It is not the closest deadline");
  }

  if (Number(task.importance) >= 4) {
    pieces.push("you marked it high-importance");
  }

  if (Number(task.avoidance) >= 4) {
    pieces.push("and you are clearly avoiding it");
  }

  if (fits) {
    pieces.push(`It fits inside the ${formatEstimate(availableMinutes).toLowerCase()} you have`);
  } else {
    pieces.push(`You cannot finish it in ${formatEstimate(availableMinutes).toLowerCase()}, but you can make meaningful progress`);
  }

  return `${pieces.join("; ")}.`;
}

/* CLOCK */

function updateClock() {
  const d = now();
  liveDate.textContent = d
    .toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric"
    })
    .toUpperCase();

  liveTime.textContent = d
    .toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit"
    })
    .toUpperCase();
}

/* RENDER RECOMMENDATION */

function renderRecommendation() {
  const task = getRecommendation();

  if (!task) {
    recommendationCard.classList.add("hidden");
    recommendationEmpty.classList.remove("hidden");
    return;
  }

  recommendationCard.classList.remove("hidden");
  recommendationEmpty.classList.add("hidden");

  const score = scoreTask(task);

  recTitle.textContent = task.title;
  recUrgency.textContent = urgencyLabel(task);
  recDue.textContent = `DUE ${duePhrase(task)}`;
  recEstimate.textContent = formatEstimate(task.estimate);
  recImportance.textContent = ratingWord(task.importance);
  recAvoidance.textContent = ratingWord(task.avoidance);
  pressureFill.style.width = `${score}%`;
  pressureValue.textContent = `${score}%`;
  recReason.textContent = recommendationReason(task);

  $("#recommendationCounter").textContent =
    `NO. ${String(tasks.filter((t) => !t.completed).length).padStart(3, "0")}`;

  startTaskButton.dataset.id = task.id;
  refuseTaskButton.dataset.id = task.id;
}

/* QUEUE */

function queueBucket(task) {
  if (task.score >= 72) return "next";
  if (task.score >= 45) return "later";
  return "fine";
}

function buildTaskRow(task, completed = false) {
  const row = taskRowTemplate.content.firstElementChild.cloneNode(true);
  const title = row.querySelector(".task-title");
  const subline = row.querySelector(".task-subline");
  const score = row.querySelector(".task-score");
  const check = row.querySelector(".task-check");
  const content = row.querySelector(".task-content");

  title.textContent = task.title;
  subline.textContent =
    `${duePhrase(task)} / ${formatEstimate(task.estimate)} / ${urgencyLabel(task)}`;
  score.textContent = completed ? "✓" : String(task.score ?? scoreTask(task)).padStart(2, "0");

  check.addEventListener("click", () => toggleComplete(task.id));
  content.addEventListener("click", () => openTaskDialog(task.id));

  return row;
}

function renderQueue() {
  const ranked = getRankedIncomplete();

  const groups = {
    next: [],
    later: [],
    fine: []
  };

  ranked.forEach((task) => groups[queueBucket(task)].push(task));

  renderGroup($("#nextList"), groups.next);
  renderGroup($("#laterList"), groups.later);
  renderGroup($("#fineList"), groups.fine);

  $("#nextCount").textContent = String(groups.next.length).padStart(2, "0");
  $("#laterCount").textContent = String(groups.later.length).padStart(2, "0");
  $("#fineCount").textContent = String(groups.fine.length).padStart(2, "0");

  const completed = tasks
    .filter((task) => task.completed)
    .sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));

  completedList.replaceChildren();

  completed.forEach((task) => {
    completedList.append(buildTaskRow(task, true));
  });

  $("#completedCount").textContent = String(completed.length).padStart(2, "0");
}

function renderGroup(container, items) {
  container.replaceChildren();

  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "list-empty";
    empty.textContent =
      container.id === "nextList"
        ? "Nothing is on fire here."
        : container.id === "laterList"
        ? "No middle-distance problems."
        : "No low-pressure tasks.";
    container.append(empty);
    return;
  }

  items.forEach((task) => container.append(buildTaskRow(task)));
}

function renderAll() {
  renderRecommendation();
  renderQueue();
}

/* TASK FORM */

function openTaskDialog(taskId = null) {
  taskForm.reset();
  $("#taskImportance").value = 3;
  $("#taskAvoidance").value = 3;
  $("#taskEstimate").value = 60;
  $("#taskId").value = "";
  deleteTaskButton.classList.add("hidden");
  $("#formMode").textContent = "NEW ENTRY";

  if (taskId) {
    const task = tasks.find((item) => item.id === taskId);
    if (!task) return;

    $("#taskId").value = task.id;
    $("#taskTitle").value = task.title;
    $("#taskDue").value = task.due;
    $("#taskEstimate").value = task.estimate;
    $("#taskImportance").value = task.importance;
    $("#taskAvoidance").value = task.avoidance;
    $("#taskNotes").value = task.notes || "";
    $("#formMode").textContent = "EDIT ENTRY";
    deleteTaskButton.classList.remove("hidden");
  } else {
    const defaultDue = new Date(Date.now() + 24 * 36e5);
    defaultDue.setMinutes(defaultDue.getMinutes() - defaultDue.getTimezoneOffset());
    $("#taskDue").value = defaultDue.toISOString().slice(0, 16);
  }

  syncRangeOutputs();
  taskDialog.showModal();
}

function syncRangeOutputs() {
  $("#importanceOutput").textContent = `${$("#taskImportance").value} / 5`;
  $("#avoidanceOutput").textContent = `${$("#taskAvoidance").value} / 5`;
}

taskForm.addEventListener("submit", (event) => {
  event.preventDefault();

  const id = $("#taskId").value;
  const data = {
    id: id || createId(),
    title: $("#taskTitle").value.trim(),
    due: $("#taskDue").value,
    estimate: Number($("#taskEstimate").value),
    importance: Number($("#taskImportance").value),
    avoidance: Number($("#taskAvoidance").value),
    notes: $("#taskNotes").value.trim(),
    completed: false,
    createdAt: Date.now()
  };

  if (id) {
    const index = tasks.findIndex((task) => task.id === id);
    if (index !== -1) {
      data.completed = tasks[index].completed;
      data.completedAt = tasks[index].completedAt || null;
      data.createdAt = tasks[index].createdAt;
      tasks[index] = data;
      saveTasks("edited task");
    }
  } else {
    tasks.push(data);
    saveTasks("added task");
  }

  refusedIds.delete(data.id);
  taskDialog.close();
  renderAll();
});

function toggleComplete(id) {
  const task = tasks.find((item) => item.id === id);
  if (!task) return;

  task.completed = !task.completed;
  task.completedAt = task.completed ? Date.now() : null;

  console.log(
    `[Do This First] ${task.completed ? "completed" : "reopened"} task`,
    task.title
  );

  saveTasks("completion changed");
  refusedIds.delete(id);

  if (focusTaskId === id && task.completed) {
    closeFocus();
  }

  renderAll();
}

deleteTaskButton.addEventListener("click", () => {
  const id = $("#taskId").value;
  const task = tasks.find((item) => item.id === id);

  if (!task) return;

  const approved = confirm(`Delete "${task.title}"?`);
  if (!approved) return;

  tasks = tasks.filter((item) => item.id !== id);
  refusedIds.delete(id);
  saveTasks("deleted task");
  taskDialog.close();
  renderAll();
});

/* RECOMMENDATION ACTIONS */

refuseTaskButton.addEventListener("click", () => {
  const id = refuseTaskButton.dataset.id;
  if (!id) return;

  refusedIds.add(id);
  console.log("[Do This First] refused recommendation", id);
  renderRecommendation();
});

startTaskButton.addEventListener("click", () => {
  const id = startTaskButton.dataset.id;
  const task = tasks.find((item) => item.id === id);
  if (!task) return;

  startFocus(task);
});

/* FOCUS TIMER */

function startFocus(task) {
  focusTaskId = task.id;
  focusPaused = false;

  const sessionMinutes = Math.max(
    1,
    Math.min(Number(task.estimate), availableMinutes)
  );

  focusRemainingSeconds = sessionMinutes * 60;

  $("#focusTaskName").textContent = task.title;
  $("#focusPanel").classList.remove("hidden");
  $("#pauseTimerButton").textContent = "PAUSE";

  console.log("[Do This First] started task", task.title, `${sessionMinutes} min`);

  updateTimerDisplay();

  clearInterval(focusInterval);
  focusInterval = setInterval(() => {
    if (focusPaused) return;

    focusRemainingSeconds -= 1;
    updateTimerDisplay();

    if (focusRemainingSeconds <= 0) {
      clearInterval(focusInterval);
      focusInterval = null;
      $("#focusTimer").textContent = "00:00";
      console.log("[Do This First] focus session ended", task.title);
    }
  }, 1000);
}

function updateTimerDisplay() {
  const minutes = Math.floor(focusRemainingSeconds / 60);
  const seconds = focusRemainingSeconds % 60;
  $("#focusTimer").textContent =
    `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

$("#pauseTimerButton").addEventListener("click", () => {
  focusPaused = !focusPaused;
  $("#pauseTimerButton").textContent = focusPaused ? "RESUME" : "PAUSE";
  console.log(`[Do This First] timer ${focusPaused ? "paused" : "resumed"}`);
});

$("#finishTaskButton").addEventListener("click", () => {
  if (!focusTaskId) return;
  const task = tasks.find((item) => item.id === focusTaskId);

  if (task && !task.completed) {
    task.completed = true;
    task.completedAt = Date.now();
    saveTasks("completed from focus session");
    console.log("[Do This First] finished task", task.title);
  }

  closeFocus();
  renderAll();
});

function closeFocus() {
  clearInterval(focusInterval);
  focusInterval = null;
  focusTaskId = null;
  $("#focusPanel").classList.add("hidden");
}

$("#closeFocusButton").addEventListener("click", closeFocus);

/* EVENTS */

$$("[data-open-form]").forEach((button) => {
  button.addEventListener("click", () => openTaskDialog());
});

$("#closeDialogButton").addEventListener("click", () => taskDialog.close());

$("#taskImportance").addEventListener("input", syncRangeOutputs);
$("#taskAvoidance").addEventListener("input", syncRangeOutputs);

$$(".time-option").forEach((button) => {
  const minutes = Number(button.dataset.minutes);

  if (minutes === availableMinutes) {
    $$(".time-option").forEach((b) => b.classList.remove("active"));
    button.classList.add("active");
  }

  button.addEventListener("click", () => {
    availableMinutes = Number(button.dataset.minutes);
    refusedIds.clear();

    $$(".time-option").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");

    saveSettings();
    console.log("[Do This First] available time changed", availableMinutes);
    renderAll();
  });
});

$("#sortButton").addEventListener("click", () => {
  sortMode = sortMode === "priority" ? "due" : "priority";
  $("#sortButton").textContent =
    `SORT: ${sortMode === "priority" ? "PRIORITY" : "DUE DATE"}`;
  console.log("[Do This First] queue sort changed", sortMode);
  renderQueue();
});

completedToggle.addEventListener("click", () => {
  const open = completedToggle.getAttribute("aria-expanded") === "true";
  completedToggle.setAttribute("aria-expanded", String(!open));
  completedList.classList.toggle("hidden", open);
});

/* SEED HELP
   Empty state stays truly empty. No fake user tasks are created.
*/

updateClock();
setInterval(updateClock, 1000);
renderAll();

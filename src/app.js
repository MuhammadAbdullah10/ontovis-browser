/* =====================================================================
 * ontovis-browser — start screen and file handling (src/app.js)
 *
 * Shows the start screen, reads the chosen file, parses it in the browser
 * with OntoVisParser and starts the same viewer the Python export uses.
 *
 * Opening a second file reloads the page with the new file's text in
 * sessionStorage: the viewer is built to start once per page, and a reload
 * is the one way to guarantee nothing from the previous graph survives.
 * ===================================================================== */
(function () {
  "use strict";

  var STYLE = window.__ONTOVIS_STYLE__ || {};
  var EXAMPLES = window.__ONTOVIS_EXAMPLES__ || {};
  var PENDING_KEY = "ontovis:pending";
  var $ = function (id) { return document.getElementById(id); };

  function showError(message) {
    var box = $("launch-error");
    box.textContent = message;
    box.hidden = false;
  }

  function setBusy(busy, label) {
    $("dropzone").classList.toggle("busy", !!busy);
    $("dz-title").textContent = busy ? (label || "Reading…") : "Drop an ontology file here";
  }

  function showLaunch() {
    document.title = "Ontology Visualiser";
    $("launch").hidden = false;
  }

  function boot(payload) {
    window.__ONTOLOGY_PAYLOAD__ = payload;
    $("launch").hidden = true;
    $("btn-open").hidden = false;
    window.ontovisStartViewer();
  }

  /* Parse and open. Returns false (and explains why on the start screen)
     when the text cannot be drawn. */
  function openText(text, name) {
    var payload;
    try {
      payload = OntoVisParser.parse(text, {sourceName: name, style: STYLE});
    } catch (error) {
      showLaunch();
      showError((name ? name + ": " : "") + (error && error.message ? error.message : String(error)));
      return false;
    }
    if (!payload.classes.length) {
      showLaunch();
      showError((name ? name + ": " : "") +
        "the file was read, but no classes were found. Check that it declares " +
        "owl:Class / rdfs:Class resources, or uses rdfs:subClassOf, domains and ranges.");
      return false;
    }
    boot(payload);
    return true;
  }

  function readFile(file, then) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () { then(String(reader.result || ""), file.name); };
    reader.onerror = function () { showLaunch(); showError("Could not read " + file.name + "."); };
    reader.readAsText(file);
  }

  /* From the start screen: parse right here. */
  function openFromLaunch(file) {
    $("launch-error").hidden = true;
    setBusy(true, "Reading " + file.name + "…");
    readFile(file, function (text, name) {
      // Let the "Reading…" state paint before a large parse blocks the page.
      setTimeout(function () { if (!openText(text, name)) setBusy(false); }, 30);
    });
  }

  /* From a running viewer: hand the text to a fresh page. */
  function openFromViewer(file) {
    readFile(file, function (text, name) {
      try {
        sessionStorage.setItem(PENDING_KEY, JSON.stringify({name: name, text: text}));
        location.hash = "";
        location.reload();
      } catch (error) {
        // Too large for sessionStorage (or storage disabled): go back to the
        // start screen and let the user pick the file there.
        location.hash = "open";
        location.reload();
      }
    });
  }

  function takePending() {
    try {
      var raw = sessionStorage.getItem(PENDING_KEY);
      if (!raw) return null;
      sessionStorage.removeItem(PENDING_KEY);
      return JSON.parse(raw);
    } catch (error) {
      return null;
    }
  }

  function viewerIsOpen() { return $("launch").hidden; }

  function wire() {
    var input = $("file-input");
    input.addEventListener("change", function () {
      var file = input.files && input.files[0];
      input.value = "";
      if (!file) return;
      if (viewerIsOpen()) openFromViewer(file); else openFromLaunch(file);
    });

    $("btn-open").addEventListener("click", function () { input.click(); });

    Array.prototype.forEach.call(document.querySelectorAll("[data-example]"), function (button) {
      button.addEventListener("click", function () {
        var key = button.getAttribute("data-example");
        var text = EXAMPLES[key];
        if (!text) { showError("That example is not bundled in this copy."); return; }
        $("launch-error").hidden = true;
        openText(text, key + ".ttl");
      });
    });

    // Drag and drop: onto the start screen, or anywhere over a running viewer.
    var zone = $("dropzone"), veil = $("drop-veil"), depth = 0;
    function hasFiles(event) {
      var types = event.dataTransfer && event.dataTransfer.types;
      return !!types && Array.prototype.indexOf.call(types, "Files") !== -1;
    }
    window.addEventListener("dragenter", function (event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth++;
      if (viewerIsOpen()) veil.hidden = false; else zone.classList.add("over");
    });
    window.addEventListener("dragover", function (event) {
      if (hasFiles(event)) event.preventDefault();
    });
    window.addEventListener("dragleave", function () {
      depth = Math.max(0, depth - 1);
      if (!depth) { veil.hidden = true; zone.classList.remove("over"); }
    });
    window.addEventListener("drop", function (event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0; veil.hidden = true; zone.classList.remove("over");
      var file = event.dataTransfer.files[0];
      if (!file) return;
      if (viewerIsOpen()) openFromViewer(file); else openFromLaunch(file);
    });
  }

  function init() {
    wire();
    var pending = takePending();
    var forceLaunch = location.hash === "#open";
    if (forceLaunch) history.replaceState(null, "", location.pathname + location.search);

    if (pending && pending.text) {
      if (openText(pending.text, pending.name)) return;
      return;                       // error already shown on the start screen
    }
    // A copy saved with "Save HTML" carries its ontology: open it straight away.
    if (window.__ONTOLOGY_PAYLOAD__ && !forceLaunch) {
      boot(window.__ONTOLOGY_PAYLOAD__);
      return;
    }
    showLaunch();
  }

  init();
})();

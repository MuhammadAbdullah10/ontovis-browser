/* =====================================================================
 * ontovis-browser — ontology parser (src/ontology-parser.js)
 *
 * Turns the text of an ontology into the payload the viewer draws: classes,
 * relations, attributes, enumeration values, a search index and statistics.
 * It is a port of the Python parser in
 * https://github.com/MuhammadAbdullah10/ontology-visualiser and is held to it
 * by tests/parser.test.mjs, which compares the output with payloads recorded
 * from that implementation.
 *
 * Reads Turtle, N-Triples, N3 and TriG (through N3.js) and RDF/XML (through
 * a small reader below, built on the browser's DOMParser).
 *
 * Exposes `OntoVisParser.parse(text, {sourceName, style})` in the browser,
 * and the same object through `module.exports` under Node (for the tests).
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("n3"), null);
  } else {
    root.OntoVisParser = factory(root.N3, root.DOMParser);
  }
})(typeof self !== "undefined" ? self : this, function (N3, DOMParserImpl) {
  "use strict";

  /* ---------------------------------------------------------------- *
   * Vocabulary
   * ---------------------------------------------------------------- */
  var RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
  var RDFS = "http://www.w3.org/2000/01/rdf-schema#";
  var OWL = "http://www.w3.org/2002/07/owl#";
  var XSD = "http://www.w3.org/2001/XMLSchema#";
  var SKOS = "http://www.w3.org/2004/02/skos/core#";
  var DCTERMS = "http://purl.org/dc/terms/";
  var DC = "http://purl.org/dc/elements/1.1/";
  var DCAM = "http://purl.org/dc/dcam/";

  var T = {
    type: RDF + "type", first: RDF + "first", rest: RDF + "rest", nil: RDF + "nil",
    Property: RDF + "Property", langString: RDF + "langString", PlainLiteral: RDF + "PlainLiteral",
    subClassOf: RDFS + "subClassOf", domain: RDFS + "domain", range: RDFS + "range",
    rdfsClass: RDFS + "Class", Resource: RDFS + "Resource", Literal: RDFS + "Literal",
    Datatype: RDFS + "Datatype", label: RDFS + "label", comment: RDFS + "comment",
    owlClass: OWL + "Class", Thing: OWL + "Thing", Nothing: OWL + "Nothing",
    Restriction: OWL + "Restriction", Ontology: OWL + "Ontology",
    NamedIndividual: OWL + "NamedIndividual", ObjectProperty: OWL + "ObjectProperty",
    DatatypeProperty: OWL + "DatatypeProperty", AnnotationProperty: OWL + "AnnotationProperty",
    FunctionalProperty: OWL + "FunctionalProperty", TransitiveProperty: OWL + "TransitiveProperty",
    SymmetricProperty: OWL + "SymmetricProperty", equivalentClass: OWL + "equivalentClass",
    unionOf: OWL + "unionOf", intersectionOf: OWL + "intersectionOf", oneOf: OWL + "oneOf",
    onProperty: OWL + "onProperty", onDatatype: OWL + "onDatatype"
  };

  var IGNORED_CLASSES = new Set([
    T.Thing, T.Nothing, T.Resource, T.Literal, T.rdfsClass, T.owlClass,
    T.Restriction, T.Ontology, T.NamedIndividual
  ]);

  var RESTRICTION_FILLERS = [
    [OWL + "someValuesFrom", "some values from"],
    [OWL + "allValuesFrom", "all values from"],
    [OWL + "onClass", "qualified cardinality"],
    [OWL + "hasValue", "has value"],
    [OWL + "onDataRange", "qualified cardinality"]
  ];

  var CARDINALITIES = [
    [OWL + "minQualifiedCardinality", "min "], [OWL + "maxQualifiedCardinality", "max "],
    [OWL + "qualifiedCardinality", "exactly "], [OWL + "minCardinality", "min "],
    [OWL + "maxCardinality", "max "], [OWL + "cardinality", "exactly "]
  ];

  var DOMAIN_PREDICATES = [T.domain, DCAM + "domainIncludes",
    "http://schema.org/domainIncludes", "https://schema.org/domainIncludes"];
  var RANGE_PREDICATES = [T.range, DCAM + "rangeIncludes",
    "http://schema.org/rangeIncludes", "https://schema.org/rangeIncludes"];

  var LABEL_PREDICATES = [T.label, SKOS + "prefLabel", DCTERMS + "title", DC + "title"];
  var COMMENT_PREDICATES = [T.comment, SKOS + "definition", DCTERMS + "description", DC + "description"];

  // Prefixes always available for CURIEs, even if the file does not declare them.
  var CORE_PREFIXES = {rdf: RDF, rdfs: RDFS, owl: OWL, xsd: XSD};

  function ParseError(message) {
    this.name = "OntologyParseError";
    this.message = message;
  }
  ParseError.prototype = Object.create(Error.prototype);

  /* ---------------------------------------------------------------- *
   * Terms and a small indexed triple store
   *
   * IRIs are plain strings, blank nodes are "_:..." strings and literals
   * are {value, language, datatype} objects (datatype null for plain).
   * ---------------------------------------------------------------- */
  function isLiteral(t) { return t !== null && typeof t === "object"; }
  function isBNode(t) { return typeof t === "string" && t.indexOf("_:") === 0; }
  function isIRI(t) { return typeof t === "string" && t.indexOf("_:") !== 0; }
  function termKey(t) {
    if (!isLiteral(t)) return t;
    return "\u0000" + t.value + "\u0000" + (t.language || "") + "\u0000" + (t.datatype || "");
  }

  function Store() {
    this.spo = new Map();     // s -> p -> [o]
    this.pos = new Map();     // p -> okey -> [s]
    this.ps = new Map();      // p -> [[s, o]]
    this.seen = new Set();
    this.size = 0;
  }
  Store.prototype.add = function (s, p, o) {
    var key = s + "\u0001" + p + "\u0001" + termKey(o);
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.size++;
    if (!this.spo.has(s)) this.spo.set(s, new Map());
    var bySubject = this.spo.get(s);
    if (!bySubject.has(p)) bySubject.set(p, []);
    bySubject.get(p).push(o);
    if (!this.pos.has(p)) this.pos.set(p, new Map());
    var byPredicate = this.pos.get(p), ok = termKey(o);
    if (!byPredicate.has(ok)) byPredicate.set(ok, []);
    byPredicate.get(ok).push(s);
    if (!this.ps.has(p)) this.ps.set(p, []);
    this.ps.get(p).push([s, o]);
  };
  Store.prototype.objects = function (s, p) {
    var bySubject = this.spo.get(s);
    return (bySubject && bySubject.get(p)) || [];
  };
  Store.prototype.first = function (s, p) {
    var list = this.objects(s, p);
    return list.length ? list[0] : null;
  };
  Store.prototype.subjects = function (p, o) {
    var byPredicate = this.pos.get(p);
    if (!byPredicate) return [];
    if (o === undefined) {
      return uniq((this.ps.get(p) || []).map(function (pair) { return pair[0]; }));
    }
    return byPredicate.get(termKey(o)) || [];
  };
  Store.prototype.pairs = function (p) { return this.ps.get(p) || []; };
  Store.prototype.has = function (s, p, o) {
    return this.objects(s, p).some(function (x) { return termKey(x) === termKey(o); });
  };

  function uniq(list) {
    var seen = new Set(), out = [];
    list.forEach(function (x) { var k = termKey(x); if (!seen.has(k)) { seen.add(k); out.push(x); } });
    return out;
  }
  function byStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  function byLowerLabel(a, b) { return byStr(a.label.toLowerCase(), b.label.toLowerCase()); }

  /* ---------------------------------------------------------------- *
   * Loading: Turtle family via N3.js, RDF/XML via DOMParser
   * ---------------------------------------------------------------- */
  function fromN3Term(term) {
    if (term.termType === "BlankNode") return "_:" + term.value;
    if (term.termType === "Literal") {
      var dt = term.datatype ? term.datatype.value : null;
      if (term.language) dt = null;
      else if (dt === XSD + "string") dt = null;
      return {value: term.value, language: term.language || null, datatype: dt};
    }
    return term.value;
  }

  function loadN3(text, format) {
    var store = new Store();
    var parser = new N3.Parser(format ? {format: format} : {});
    var quads = parser.parse(text);
    quads.forEach(function (q) {
      store.add(fromN3Term(q.subject), fromN3Term(q.predicate), fromN3Term(q.object));
    });
    var prefixes = {};
    var raw = parser._prefixes || {};
    Object.keys(raw).forEach(function (k) {
      var v = raw[k];
      prefixes[k] = typeof v === "string" ? v : (v && v.value) || "";
    });
    return {store: store, prefixes: prefixes};
  }

  function looksLikeXml(text) {
    return /^\s*(﻿)?\s*<(\?xml|!--|!DOCTYPE|[A-Za-z_][\w.-]*:?[\w.-]*[\s>])/.test(text) &&
           /<([\w.-]+:)?RDF[\s>]/.test(text);
  }

  /* A compact RDF/XML reader covering what ontology editors write:
     node elements (rdf:Description and typed nodes), rdf:about / rdf:ID /
     rdf:nodeID, rdf:resource, nested nodes, property attributes,
     rdf:parseType="Resource" | "Collection" | "Literal", rdf:datatype,
     xml:lang and xml:base. */
  var XMLSerializerImpl = typeof XMLSerializer !== "undefined" ? XMLSerializer : null;

  function loadRdfXml(text) {
    if (!DOMParserImpl && typeof require === "function") {
      // Node (tests): borrow jsdom's DOM implementation if it is installed.
      try {
        var win = new (require("jsdom").JSDOM)("").window;
        DOMParserImpl = win.DOMParser;
        XMLSerializerImpl = win.XMLSerializer;
      } catch (e) { /* fall through to the error below */ }
    }
    if (!DOMParserImpl) throw new Error("RDF/XML needs a browser DOMParser");
    var doc = new DOMParserImpl().parseFromString(text, "application/xml");
    var err = doc.getElementsByTagName("parsererror")[0];
    if (err) throw new Error(err.textContent.trim().split("\n")[0]);
    var rootEl = doc.documentElement;
    var store = new Store(), prefixes = {}, bnodeCount = 0;
    var XMLNS = "http://www.w3.org/XML/1998/namespace";

    function fresh() { return "_:x" + (bnodeCount++); }
    function iriOf(el) { return (el.namespaceURI || "") + el.localName; }
    function resolve(ref, base) {
      if (/^[a-zA-Z][\w+.-]*:/.test(ref)) return ref;
      if (!base) return ref;
      if (ref === "") return base.replace(/#.*$/, "");
      if (ref.charAt(0) === "#") return base.replace(/#.*$/, "") + ref;
      try { return new URL(ref, base).href; } catch (e) { return base + ref; }
    }
    function baseOf(el, inherited) {
      var b = el.getAttributeNS(XMLNS, "base");
      return b ? resolve(b, inherited) : inherited;
    }
    function langOf(el, inherited) {
      return el.hasAttributeNS(XMLNS, "lang") ? el.getAttributeNS(XMLNS, "lang") : inherited;
    }
    function rdfAttr(el, name) {
      return el.hasAttributeNS(RDF, name) ? el.getAttributeNS(RDF, name) : null;
    }
    function elementChildren(el) {
      var out = [];
      for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 1) out.push(c);
      return out;
    }
    function isSyntaxAttr(attr) {
      if (attr.name === "xmlns" || attr.prefix === "xmlns") return true;
      if (attr.namespaceURI === XMLNS) return true;
      if (!attr.namespaceURI) return true;   // unqualified attributes carry no triples
      if (attr.namespaceURI === RDF &&
          ["about", "ID", "nodeID", "resource", "datatype", "parseType", "bagID", "aboutEach",
           "aboutEachPrefix"].indexOf(attr.localName) !== -1) return true;
      return false;
    }

    function nodeElement(el, base, lang) {
      base = baseOf(el, base); lang = langOf(el, lang);
      var subject;
      var about = rdfAttr(el, "about"), id = rdfAttr(el, "ID"), nodeID = rdfAttr(el, "nodeID");
      if (about !== null) subject = resolve(about, base);
      else if (id !== null) subject = resolve("#" + id, base);
      else if (nodeID !== null) subject = "_:n" + nodeID;
      else subject = fresh();
      if (!(el.namespaceURI === RDF && el.localName === "Description")) {
        store.add(subject, T.type, iriOf(el));
      }
      Array.prototype.forEach.call(el.attributes, function (attr) {
        if (isSyntaxAttr(attr)) return;
        var p = attr.namespaceURI + attr.localName;
        if (p === T.type) store.add(subject, p, resolve(attr.value, base));
        else store.add(subject, p, {value: attr.value, language: lang || null, datatype: null});
      });
      elementChildren(el).forEach(function (child) { propertyElement(subject, child, base, lang); });
      return subject;
    }

    function propertyElement(subject, el, base, lang) {
      base = baseOf(el, base); lang = langOf(el, lang);
      var p = iriOf(el);
      if (el.namespaceURI === RDF && el.localName === "li") p = RDF + "_1";
      var parseType = rdfAttr(el, "parseType");
      var resource = rdfAttr(el, "resource"), nodeID = rdfAttr(el, "nodeID");
      var datatype = rdfAttr(el, "datatype");
      var kids = elementChildren(el);

      if (parseType === "Collection") {
        var items = kids.map(function (k) { return nodeElement(k, base, lang); });
        if (!items.length) { store.add(subject, p, T.nil); return; }
        var head = fresh(), cell = head;
        items.forEach(function (item, i) {
          store.add(cell, T.first, item);
          var next = i + 1 < items.length ? fresh() : T.nil;
          store.add(cell, T.rest, next);
          cell = next;
        });
        store.add(subject, p, head);
        return;
      }
      if (parseType === "Resource") {
        var node = fresh();
        store.add(subject, p, node);
        kids.forEach(function (k) { propertyElement(node, k, base, lang); });
        return;
      }
      if (parseType === "Literal") {
        var xml = new XMLSerializerImpl();
        var content = Array.prototype.map.call(el.childNodes, function (n) {
          return xml.serializeToString(n);
        }).join("");
        store.add(subject, p, {value: content, language: null, datatype: RDF + "XMLLiteral"});
        return;
      }
      if (kids.length) {
        store.add(subject, p, nodeElement(kids[0], base, lang));
        return;
      }
      var object = null;
      if (resource !== null) object = resolve(resource, base);
      else if (nodeID !== null) object = "_:n" + nodeID;
      var extra = Array.prototype.filter.call(el.attributes, function (a) { return !isSyntaxAttr(a); });
      if (object === null && extra.length) object = fresh();
      if (object !== null) {
        store.add(subject, p, object);
        extra.forEach(function (attr) {
          var ap = attr.namespaceURI + attr.localName;
          if (ap === T.type) store.add(object, ap, resolve(attr.value, base));
          else store.add(object, ap, {value: attr.value, language: lang || null, datatype: null});
        });
        return;
      }
      var lit = el.textContent;
      if (datatype !== null) {
        var dt = resolve(datatype, base);
        store.add(subject, p, {value: lit, language: null, datatype: dt === XSD + "string" ? null : dt});
      } else {
        store.add(subject, p, {value: lit, language: lang || null, datatype: null});
      }
    }

    // Prefixes declared anywhere in the document, for CURIEs.
    (function collect(el) {
      Array.prototype.forEach.call(el.attributes, function (attr) {
        if (attr.prefix === "xmlns") prefixes[attr.localName] = attr.value;
      });
      elementChildren(el).forEach(collect);
    })(rootEl);

    var base = baseOf(rootEl, "");
    var lang = langOf(rootEl, null);
    if (rootEl.namespaceURI === RDF && rootEl.localName === "RDF") {
      elementChildren(rootEl).forEach(function (child) { nodeElement(child, base, lang); });
    } else {
      nodeElement(rootEl, base, lang);
    }
    return {store: store, prefixes: prefixes};
  }

  function loadGraph(text) {
    var errors = [];
    if (looksLikeXml(text)) {
      try { return loadRdfXml(text); } catch (e) { errors.push("rdf/xml: " + e.message); }
    }
    var formats = [null, "N3"];
    for (var i = 0; i < formats.length; i++) {
      try {
        return loadN3(text, formats[i]);
      } catch (e) {
        errors.push((formats[i] || "turtle") + ": " + e.message);
      }
    }
    if (!looksLikeXml(text) && /^\s*<[?!A-Za-z]/.test(text)) {
      try { return loadRdfXml(text); } catch (e) { errors.push("rdf/xml: " + e.message); }
    }
    throw new ParseError(
      "Unable to parse ontology. Please check that the uploaded file is valid Turtle/RDF.\n\n" +
      "Parser said: " + (errors[0] || "unknown error"));
  }

  /* ---------------------------------------------------------------- *
   * The parser proper — mirrors OntologyParser method by method
   * ---------------------------------------------------------------- */
  function OntologyParser(store, prefixes, options) {
    this.g = store;
    this.preferredLanguage = (options && options.preferredLanguage) || "en";
    this.includeInherited = !(options && options.includeInheritedAttributes === false);
    var ns = {};
    Object.keys(CORE_PREFIXES).forEach(function (k) { ns[k] = CORE_PREFIXES[k]; });
    Object.keys(prefixes || {}).forEach(function (k) { if (k && prefixes[k]) ns[k] = prefixes[k]; });
    this.namespaces = ns;
    // Longest namespace first, so ex: wins over a shorter overlapping prefix.
    this.nsList = Object.keys(ns).map(function (k) { return [k, ns[k]]; })
      .sort(function (a, b) { return b[1].length - a[1].length || byStr(a[0], b[0]); });
  }

  var P = OntologyParser.prototype;

  P.isDatatype = function (term) {
    if (!isIRI(term)) return false;
    return term.indexOf(XSD) === 0 || term === T.Literal || term === T.langString ||
           term === T.PlainLiteral || this.g.has(term, T.type, T.Datatype);
  };

  P.domainTerms = function (prop) {
    var g = this.g;
    return uniq([].concat.apply([], DOMAIN_PREDICATES.map(function (p) { return g.objects(prop, p); })));
  };
  P.rangeTerms = function (prop) {
    var g = this.g;
    return uniq([].concat.apply([], RANGE_PREDICATES.map(function (p) { return g.objects(prop, p); })));
  };

  P.collectionMembers = function (collection) {
    var members = [], current = collection, guard = 0;
    while (current && current !== T.nil && guard < 5000) {
      var first = this.g.first(current, T.first);
      if (first !== null) members.push(first);
      current = this.g.first(current, T.rest);
      guard++;
    }
    return members;
  };

  P.restrictionFiller = function (restriction) {
    for (var i = 0; i < RESTRICTION_FILLERS.length; i++) {
      var filler = this.g.first(restriction, RESTRICTION_FILLERS[i][0]);
      if (filler !== null) {
        return [filler, this.cardinalityNote(restriction) || RESTRICTION_FILLERS[i][1]];
      }
    }
    return [null, null];
  };

  P.cardinalityNote = function (restriction) {
    for (var i = 0; i < CARDINALITIES.length; i++) {
      var value = this.g.first(restriction, CARDINALITIES[i][0]);
      if (isLiteral(value)) return CARDINALITIES[i][1] + value.value;
    }
    return null;
  };

  P.expandClassExpression = function (term, followRestrictions) {
    if (followRestrictions === undefined) followRestrictions = true;
    if (term === null || term === undefined) return [];
    if (isIRI(term)) return (IGNORED_CLASSES.has(term) || this.isDatatype(term)) ? [] : [term];
    if (!isBNode(term)) return [];
    var self = this, out = [];
    [T.unionOf, T.intersectionOf].forEach(function (predicate) {
      self.g.objects(term, predicate).forEach(function (collection) {
        self.collectionMembers(collection).forEach(function (member) {
          out = out.concat(self.expandClassExpression(member, followRestrictions));
        });
      });
    });
    if (followRestrictions && this.g.has(term, T.type, T.Restriction)) {
      var filler = this.restrictionFiller(term)[0];
      if (filler !== null && filler !== term) out = out.concat(this.expandClassExpression(filler));
    }
    return uniq(out);
  };

  P.restrictionsIn = function (expression) {
    var self = this, out = [];
    if (isBNode(expression)) {
      if (this.g.has(expression, T.type, T.Restriction)) return [expression];
      [T.intersectionOf, T.unionOf].forEach(function (predicate) {
        self.g.objects(expression, predicate).forEach(function (collection) {
          self.collectionMembers(collection).forEach(function (member) {
            out = out.concat(self.restrictionsIn(member));
          });
        });
      });
    }
    return out;
  };

  /* Labels, CURIEs ------------------------------------------------- */
  P.literalFor = function (subject, predicates) {
    var fallback = null;
    for (var i = 0; i < predicates.length; i++) {
      var values = this.g.objects(subject, predicates[i]);
      for (var j = 0; j < values.length; j++) {
        var v = values[j];
        if (!isLiteral(v)) continue;
        if (v.language === this.preferredLanguage || !v.language) return v.value.trim();
        fallback = fallback || v.value.trim();
      }
    }
    return fallback;
  };

  function localName(term) {
    var text = String(term), seps = ["#", "/", ":"];
    for (var i = 0; i < seps.length; i++) {
      var at = text.lastIndexOf(seps[i]);
      if (at !== -1) {
        var candidate = text.slice(at + 1);
        if (candidate) return candidate;
      }
    }
    return text;
  }

  P.labelFor = function (term) {
    return this.literalFor(term, LABEL_PREDICATES) || localName(term);
  };
  P.commentFor = function (term) { return this.literalFor(term, COMMENT_PREDICATES); };

  P.curie = function (term) {
    if (!isIRI(term)) return String(term);
    for (var i = 0; i < this.nsList.length; i++) {
      var ns = this.nsList[i][1];
      if (term.indexOf(ns) === 0 && term.length > ns.length) {
        var local = term.slice(ns.length);
        if (/^[A-Za-z_À-￿][\w.\-·À-￿]*$/.test(local) && !/\.$/.test(local)) {
          return this.nsList[i][0] + ":" + local;
        }
      }
    }
    return term;
  };

  P.ontologyTitle = function () {
    var subjects = this.g.subjects(T.type, T.Ontology);
    if (!subjects.length) return null;
    return this.literalFor(subjects[0], LABEL_PREDICATES) || localName(subjects[0]);
  };

  /* Classification -------------------------------------------------- */
  P.classifyProperties = function () {
    var g = this.g, self = this;
    var objectProps = new Set(g.subjects(T.type, T.ObjectProperty).filter(isIRI));
    var datatypeProps = new Set(g.subjects(T.type, T.DatatypeProperty).filter(isIRI));
    var annotations = new Set(g.subjects(T.type, T.AnnotationProperty).filter(isIRI));

    var untyped = g.subjects(T.type, T.Property);
    DOMAIN_PREDICATES.concat(RANGE_PREDICATES).forEach(function (p) {
      untyped = untyped.concat(g.subjects(p));
    });
    uniq(untyped).forEach(function (prop) {
      if (!isIRI(prop) || objectProps.has(prop) || datatypeProps.has(prop) || annotations.has(prop)) return;
      var ranges = self.rangeTerms(prop);
      if (ranges.some(function (r) { return self.isDatatype(r); })) datatypeProps.add(prop);
      else if (ranges.length) objectProps.add(prop);
      else datatypeProps.add(prop);
    });

    objectProps.forEach(function (p) { datatypeProps.delete(p); });
    annotations.forEach(function (p) { objectProps.delete(p); datatypeProps.delete(p); });
    return [objectProps, datatypeProps];
  };

  P.collectClasses = function (objectProps, datatypeProps) {
    var g = this.g, self = this, candidates = new Set();
    [T.owlClass, T.rdfsClass].forEach(function (type) {
      g.subjects(T.type, type).forEach(function (s) { if (isIRI(s)) candidates.add(s); });
    });
    g.pairs(T.subClassOf).forEach(function (pair) {
      pair.forEach(function (term) { if (isIRI(term)) candidates.add(term); });
    });
    objectProps.forEach(function (prop) {
      self.domainTerms(prop).concat(self.rangeTerms(prop)).forEach(function (term) {
        self.expandClassExpression(term).forEach(function (c) { candidates.add(c); });
      });
    });
    datatypeProps.forEach(function (prop) {
      self.domainTerms(prop).forEach(function (term) {
        self.expandClassExpression(term).forEach(function (c) { candidates.add(c); });
      });
    });
    g.subjects(T.type, T.Restriction).forEach(function (restriction) {
      RESTRICTION_FILLERS.forEach(function (f) {
        g.objects(restriction, f[0]).forEach(function (term) {
          if (isIRI(term) && !self.isDatatype(term)) candidates.add(term);
        });
      });
    });
    var out = new Set();
    candidates.forEach(function (c) { if (!IGNORED_CLASSES.has(c) && !self.isDatatype(c)) out.add(c); });
    return out;
  };

  /* Relations ------------------------------------------------------- */
  function relationId(rel) {
    return rel.source + "|" + (rel.uri || "subClassOf") + "|" + rel.target + "|" + rel.origin;
  }
  function makeRelation(fields) {
    var rel = {
      id: null, source: fields.source, target: fields.target, kind: fields.kind,
      label: fields.label || "", uri: fields.uri || null, curie: fields.curie || null,
      origin: fields.origin || "domain_range", note: fields.note || null
    };
    rel.id = relationId(rel);
    return rel;
  }

  P.subclassRelations = function (classUris) {
    var self = this, out = [];
    this.g.pairs(T.subClassOf).forEach(function (pair) {
      var child = pair[0], parent = pair[1];
      if (!isIRI(child) || !classUris.has(child)) return;
      self.expandClassExpression(parent, false).forEach(function (resolved) {
        if (classUris.has(resolved) && resolved !== child) {
          out.push(makeRelation({source: child, target: resolved, kind: "subclass",
                                 label: "subClassOf", origin: "asserted"}));
        }
      });
    });
    return out;
  };

  P.domainRangeRelations = function (prop, classUris) {
    var self = this;
    var expand = function (terms) {
      var out = [];
      terms.forEach(function (t) {
        self.expandClassExpression(t).forEach(function (c) { if (classUris.has(c)) out.push(c); });
      });
      return uniq(out);
    };
    var domains = expand(this.domainTerms(prop));
    var ranges = expand(this.rangeTerms(prop));
    if (!domains.length || !ranges.length) return [];
    var strictSet = function (predicate) {
      var s = new Set();
      self.g.objects(prop, predicate).forEach(function (t) {
        self.expandClassExpression(t).forEach(function (c) { s.add(c); });
      });
      return s;
    };
    var strictDomains = strictSet(T.domain), strictRanges = strictSet(T.range);
    var label = this.labelFor(prop), curie = this.curie(prop), out = [];
    domains.forEach(function (d) {
      ranges.forEach(function (r) {
        out.push(makeRelation({
          source: d, target: r, kind: "object", label: label, uri: prop, curie: curie,
          origin: (strictDomains.has(d) && strictRanges.has(r)) ? "domain_range" : "domain_includes"
        }));
      });
    });
    return out;
  };

  P.restrictionRelations = function (classUris, objectProps, datatypeProps) {
    var self = this, relations = [], extra = new Map();
    [T.subClassOf, T.equivalentClass].forEach(function (predicate) {
      self.g.pairs(predicate).forEach(function (pair) {
        var owner = pair[0], expression = pair[1];
        if (!isIRI(owner) || !classUris.has(owner)) return;
        self.restrictionsIn(expression).forEach(function (restriction) {
          var prop = self.g.first(restriction, T.onProperty);
          if (!isIRI(prop)) return;
          var fn = self.restrictionFiller(restriction), filler = fn[0], note = fn[1];
          if (datatypeProps.has(prop)) {
            if (!extra.has(owner)) extra.set(owner, new Set());
            extra.get(owner).add(prop);
            return;
          }
          if (!objectProps.has(prop)) return;
          self.expandClassExpression(filler).forEach(function (target) {
            if (classUris.has(target) && target !== owner) {
              relations.push(makeRelation({
                source: owner, target: target, kind: "object",
                label: self.labelFor(prop), uri: prop, curie: self.curie(prop),
                origin: "restriction", note: note
              }));
            }
          });
        });
      });
    });
    return [relations, extra];
  };

  function dedupeRelations(relations) {
    var seen = new Set(), out = [];
    relations.forEach(function (rel) {
      var key = rel.source + "\u0001" + rel.target + "\u0001" + rel.kind + "\u0001" + rel.uri;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(rel);
    });
    return out;
  }

  /* Attributes ------------------------------------------------------ */
  P.datatypeRange = function (prop) {
    var terms = this.rangeTerms(prop);
    for (var i = 0; i < terms.length; i++) {
      var term = terms[i];
      if (isIRI(term)) return [term, this.curie(term)];
      if (isBNode(term)) {
        var members = this.g.objects(term, T.onDatatype);
        for (var j = 0; j < members.length; j++) {
          if (isIRI(members[j])) return [members[j], this.curie(members[j])];
        }
      }
    }
    return [null, null];
  };

  P.attachDatatypeProperties = function (classes, datatypeProps, classUris, restrictionDatatypes) {
    var self = this, attached = new Set();
    function add(owner, prop) {
      var cls = classes.get(owner);
      if (!cls) return;
      if (cls.datatype_properties.some(function (p) { return p.uri === prop; })) return;
      var range = self.datatypeRange(prop);
      cls.datatype_properties.push({
        uri: prop, label: self.labelFor(prop), curie: self.curie(prop),
        range_label: range[1], range_uri: range[0], comment: self.commentFor(prop),
        inherited_from: null
      });
      attached.add(prop);
    }
    Array.from(datatypeProps).sort(byStr).forEach(function (prop) {
      self.domainTerms(prop).forEach(function (term) {
        self.expandClassExpression(term).forEach(function (d) { if (classUris.has(d)) add(d, prop); });
      });
    });
    restrictionDatatypes.forEach(function (props, owner) {
      Array.from(props).sort(byStr).forEach(function (prop) { add(owner, prop); });
    });
    classes.forEach(function (cls) { cls.datatype_properties.sort(byLowerLabel); });
    return attached;
  };

  P.propagateInheritedAttributes = function (classes, relations) {
    var parents = new Map();
    relations.forEach(function (rel) {
      if (rel.kind !== "subclass") return;
      if (!parents.has(rel.source)) parents.set(rel.source, []);
      parents.get(rel.source).push(rel.target);
    });
    var resolved = new Map();
    function inheritedFor(uri, seen) {
      if (resolved.has(uri)) return resolved.get(uri);
      if (seen.has(uri)) return [];
      var collected = [];
      (parents.get(uri) || []).forEach(function (parentUri) {
        var parent = classes.get(parentUri);
        if (!parent) return;
        parent.datatype_properties.forEach(function (prop) {
          var copy = {};
          Object.keys(prop).forEach(function (k) { copy[k] = prop[k]; });
          copy.inherited_from = prop.inherited_from || parentUri;
          collected.push(copy);
        });
        var nextSeen = new Set(seen); nextSeen.add(uri);
        collected = collected.concat(inheritedFor(parentUri, nextSeen));
      });
      resolved.set(uri, collected);
      return collected;
    }
    var order = Array.from(classes.keys());
    // Resolve every class against the *declared* attributes first, exactly as
    // the Python implementation does (it walks classes in insertion order
    // while the memo fills up).
    order.forEach(function (uri) {
      var cls = classes.get(uri);
      var own = new Set(cls.datatype_properties.map(function (p) { return p.uri; }));
      var added = new Set();
      inheritedFor(uri, new Set()).forEach(function (prop) {
        if (own.has(prop.uri) || added.has(prop.uri)) return;
        added.add(prop.uri);
        cls.datatype_properties.push(prop);
      });
      cls.datatype_properties.sort(function (a, b) {
        var ai = a.inherited_from ? 1 : 0, bi = b.inherited_from ? 1 : 0;
        return ai - bi || byLowerLabel(a, b);
      });
    });
  };

  /* Enumerations ---------------------------------------------------- */
  P.enumValue = function (term, source) {
    if (isIRI(term)) {
      return {key: term, label: this.labelFor(term), curie: this.curie(term), uri: term,
              comment: this.commentFor(term), source: source};
    }
    if (isLiteral(term)) {
      var text = term.value;
      var dtCurie = term.datatype ? this.curie(term.datatype) : null;
      var lang = term.language ? "@" + term.language : "";
      return {
        key: '"' + text + '"' + (term.datatype ? "^^" + term.datatype : "") + lang,
        label: text,
        curie: '"' + text + '"' + (dtCurie ? "^^" + dtCurie : "") + lang,
        uri: null, comment: null, source: source
      };
    }
    return null;
  };

  P.attachEnumValues = function (classes, classUris, propertyUris) {
    var g = this.g, self = this;
    var notIndividuals = new Set();
    classUris.forEach(function (c) { notIndividuals.add(c); });
    propertyUris.forEach(function (p) { notIndividuals.add(p); });
    [T.owlClass, T.rdfsClass, T.Restriction, T.Ontology, T.Datatype, T.Property,
     T.ObjectProperty, T.DatatypeProperty, T.AnnotationProperty, T.FunctionalProperty,
     T.TransitiveProperty, T.SymmetricProperty].forEach(function (type) {
      g.subjects(T.type, type).forEach(function (s) { notIndividuals.add(s); });
    });
    DOMAIN_PREDICATES.concat(RANGE_PREDICATES).forEach(function (p) {
      g.subjects(p).forEach(function (s) { notIndividuals.add(s); });
    });

    Array.from(classUris).sort(byStr).forEach(function (clsUri) {
      var cls = classes.get(clsUri);
      if (!cls) return;
      var values = new Map();
      var holders = [clsUri].concat(g.objects(clsUri, T.equivalentClass).filter(isBNode));
      holders.forEach(function (holder) {
        g.objects(holder, T.oneOf).forEach(function (collection) {
          self.collectionMembers(collection).forEach(function (member) {
            var value = self.enumValue(member, "oneOf");
            if (value && !values.has(value.key)) values.set(value.key, value);
          });
        });
      });
      var typed = [];
      g.subjects(T.type, clsUri).forEach(function (member) {
        if (!isIRI(member) || notIndividuals.has(member)) return;
        var value = self.enumValue(member, "individual");
        if (value && !values.has(value.key)) typed.push(value);
      });
      typed.sort(byLowerLabel).forEach(function (value) {
        if (!values.has(value.key)) values.set(value.key, value);
      });
      cls.enum_values = Array.from(values.values());
    });
  };

  /* Main parse ------------------------------------------------------ */
  P.parse = function (sourceName) {
    var self = this;
    var split = this.classifyProperties(), objectProps = split[0], datatypeProps = split[1];
    var classUris = this.collectClasses(objectProps, datatypeProps);

    var classes = new Map();
    Array.from(classUris).sort(byStr).forEach(function (uri) {
      classes.set(uri, {uri: uri, label: self.labelFor(uri), curie: self.curie(uri),
                        comment: self.commentFor(uri), datatype_properties: [], enum_values: []});
    });

    var relations = this.subclassRelations(classUris);
    var attachedObject = new Set();
    Array.from(objectProps).sort(byStr).forEach(function (prop) {
      var edges = self.domainRangeRelations(prop, classUris);
      if (edges.length) { attachedObject.add(prop); relations = relations.concat(edges); }
    });
    var restr = this.restrictionRelations(classUris, objectProps, datatypeProps);
    restr[0].forEach(function (edge) { if (edge.uri) attachedObject.add(edge.uri); });
    relations = dedupeRelations(relations.concat(restr[0]));

    var attachedDatatype = this.attachDatatypeProperties(classes, datatypeProps, classUris, restr[1]);

    var unattached = [];
    Array.from(objectProps).sort(byStr).forEach(function (prop) {
      if (attachedObject.has(prop)) return;
      unattached.push({uri: prop, label: self.labelFor(prop), curie: self.curie(prop), kind: "object",
        comment: self.commentFor(prop),
        reason: "No domain/range (rdfs:domain/range or dcam:domainIncludes/rangeIncludes) pointing at known classes"});
    });
    Array.from(datatypeProps).sort(byStr).forEach(function (prop) {
      if (attachedDatatype.has(prop)) return;
      unattached.push({uri: prop, label: self.labelFor(prop), curie: self.curie(prop), kind: "datatype",
        comment: self.commentFor(prop), reason: "No rdfs:domain or dcam:domainIncludes declared"});
    });

    if (this.includeInherited) this.propagateInheritedAttributes(classes, relations);

    var propertyUris = new Set();
    objectProps.forEach(function (p) { propertyUris.add(p); });
    datatypeProps.forEach(function (p) { propertyUris.add(p); });
    this.attachEnumValues(classes, classUris, propertyUris);

    var warnings = [];
    if (unattached.length) {
      warnings.push(unattached.length + " propert" + (unattached.length === 1 ? "y" : "ies") +
        " could not be attached to a class (missing domain/range). They are still searchable.");
    }
    return {
      classes: classes, relations: relations, unattached: unattached,
      namespaces: this.namespaces, title: this.ontologyTitle(),
      sourceName: sourceName || null, warnings: warnings
    };
  };

  /* ---------------------------------------------------------------- *
   * Payload — mirrors graph_builder.build_payload
   * ---------------------------------------------------------------- */
  function sortedClasses(onto) {
    return Array.from(onto.classes.values()).sort(byLowerLabel);
  }

  function statistics(onto) {
    var objectUris = new Set(), datatypeUris = new Set();
    onto.relations.forEach(function (r) { if (r.kind === "object" && r.uri) objectUris.add(r.uri); });
    onto.unattached.forEach(function (p) {
      if (p.kind === "object") objectUris.add(p.uri); else datatypeUris.add(p.uri);
    });
    var enumerations = 0, enumValues = 0;
    onto.classes.forEach(function (c) {
      c.datatype_properties.forEach(function (p) { if (!p.inherited_from) datatypeUris.add(p.uri); });
      if (c.enum_values.length) enumerations++;
      enumValues += c.enum_values.length;
    });
    var sub = onto.relations.filter(function (r) { return r.kind === "subclass"; }).length;
    var obj = onto.relations.filter(function (r) { return r.kind === "object"; }).length;
    return {classes: onto.classes.size, objectProperties: objectUris.size,
            datatypeProperties: datatypeUris.size, subclassRelations: sub, objectRelations: obj,
            enumerations: enumerations, enumValues: enumValues, totalRelationships: sub + obj};
  }

  function classToDict(cls) {
    return {
      id: cls.uri, uri: cls.uri, label: cls.label, curie: cls.curie, comment: cls.comment,
      datatypes: cls.datatype_properties.map(function (d) {
        return {id: cls.uri + "|dt|" + d.uri, uri: d.uri, label: d.label, curie: d.curie,
                range: d.range_label, rangeUri: d.range_uri, comment: d.comment,
                inheritedFrom: d.inherited_from};
      }),
      enums: cls.enum_values.map(function (e) {
        return {id: cls.uri + "|enum|" + e.key, uri: e.uri, label: e.label, curie: e.curie,
                comment: e.comment, source: e.source};
      })
    };
  }

  function searchIndex(onto) {
    var entries = [], classes = sortedClasses(onto);
    var labelOf = function (uri) { var c = onto.classes.get(uri); return c ? c.label : uri; };
    classes.forEach(function (c) {
      entries.push({kind: "class", label: c.label, curie: c.curie, detail: c.comment || c.curie, target: c.uri});
    });
    var seenProps = new Set(), distinct = [];
    onto.relations.forEach(function (r) {
      if (r.kind !== "object" || !r.uri || seenProps.has(r.uri)) return;
      seenProps.add(r.uri); distinct.push(r);
    });
    distinct.sort(byLowerLabel).forEach(function (rel) {
      var endpoints = onto.relations.filter(function (r) {
        return r.kind === "object" && r.uri === rel.uri;
      });
      entries.push({
        kind: "objectProperty", label: rel.label, curie: rel.curie || "",
        detail: endpoints.slice(0, 3).map(function (r) {
          return labelOf(r.source) + " → " + labelOf(r.target);
        }).join(" · "),
        target: rel.uri, edgeIds: endpoints.map(function (r) { return r.id; })
      });
    });
    var seenAttr = new Set();
    classes.forEach(function (c) {
      c.datatype_properties.forEach(function (p) {
        if (p.inherited_from) return;
        var key = c.uri + "\u0001" + p.uri;
        if (seenAttr.has(key)) return;
        seenAttr.add(key);
        entries.push({kind: "datatypeProperty", label: p.label, curie: p.curie,
          detail: c.label + (p.range_label ? " · " + p.range_label : ""),
          target: c.uri + "|dt|" + p.uri, owner: c.uri});
      });
    });
    classes.forEach(function (c) {
      c.enum_values.forEach(function (v) {
        entries.push({kind: "enumValue", label: v.label, curie: v.curie, detail: "value of " + c.label,
          target: c.uri + "|enum|" + v.key, owner: c.uri});
      });
    });
    onto.unattached.forEach(function (p) {
      entries.push({kind: p.kind === "object" ? "objectProperty" : "datatypeProperty",
        label: p.label, curie: p.curie, detail: p.reason, target: null, unattached: true});
    });
    return entries;
  }

  function generatedStamp() {
    var d = new Date(), pad = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()) + " " +
           pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()) + " UTC";
  }

  function buildPayload(onto, options) {
    options = options || {};
    return {
      meta: {
        title: options.title || onto.title || "Ontology",
        source: onto.sourceName || "ontology.ttl",
        generated: generatedStamp(),
        namespaces: onto.namespaces,
        embedded: !!options.embedded,
        warnings: onto.warnings
      },
      stats: statistics(onto),
      classes: sortedClasses(onto).map(classToDict),
      relations: onto.relations.map(function (r) {
        return {id: r.id, source: r.source, target: r.target, kind: r.kind, label: r.label,
                uri: r.uri, curie: r.curie, origin: r.origin, note: r.note};
      }),
      searchIndex: searchIndex(onto),
      unattachedProperties: onto.unattached.map(function (p) {
        return {uri: p.uri, label: p.label, curie: p.curie, kind: p.kind,
                comment: p.comment, reason: p.reason};
      }),
      style: options.style || {}
    };
  }

  /* ---------------------------------------------------------------- *
   * Public API
   * ---------------------------------------------------------------- */
  function parse(text, options) {
    options = options || {};
    if (typeof text !== "string") text = String(text || "");
    text = text.replace(/^﻿/, "");
    var loaded = loadGraph(text);
    var parser = new OntologyParser(loaded.store, loaded.prefixes, options);
    var onto = parser.parse(options.sourceName);
    return buildPayload(onto, options);
  }

  return {parse: parse, ParseError: ParseError, version: "1"};
});

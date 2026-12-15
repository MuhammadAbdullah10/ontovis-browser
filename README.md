# ontovis-browser

**Explore OWL and RDFS ontologies in your browser.** One HTML file: open it,
drop in an ontology, and see its classes, relationships, attributes and
enumerations as an interactive graph. No installation, no Python, no server,
and it works offline.

**Use it online:** https://muhammadabdullah10.github.io/ontovis-browser/
**Or download it:** [`index.html`](https://github.com/MuhammadAbdullah10/ontovis-browser/raw/main/index.html) and double-click it.

![The graph view, with a class's attributes and enumeration values opened](screenshots/graph.png)

This is the browser edition of
[ontology-visualiser](https://github.com/MuhammadAbdullah10/ontology-visualiser),
which also offers a Streamlit app, a command line and a Python library. Both
read ontologies the same way and draw the same graph.

---

## Getting started

There are three ways to run it. All of them give you the same tool.

| | How | Good for |
|---|---|---|
| **Online** | Open https://muhammadabdullah10.github.io/ontovis-browser/ | Trying it, sharing a link |
| **Downloaded** | Save [`index.html`](https://github.com/MuhammadAbdullah10/ontovis-browser/raw/main/index.html) anywhere and double-click it | Offline work, private ontologies |
| **From the repo** | `git clone https://github.com/MuhammadAbdullah10/ontovis-browser` and open `index.html` | Changing the tool |

Any current browser works: Chrome, Edge, Firefox or Safari.

**Your files stay on your computer.** The ontology is read and parsed by the
page itself. Nothing is uploaded anywhere, even on the online version.

![The start screen](screenshots/start-screen.png)

## How to use it

### Open an ontology

- **Drop** a file onto the start screen, or click **choose a file**.
- Or click one of the **examples** to look around first.
- Once a graph is open, **Open file** in the top bar (or dropping a file
  anywhere on the page) loads a different ontology.

Supported formats:

| Format | Usual extensions |
|---|---|
| Turtle | `.ttl` |
| RDF/XML (Protégé's default) | `.owl`, `.rdf`, `.xml` |
| N-Triples | `.nt` |
| N3, TriG | `.n3`, `.trig` |

If a file can't be read, the start screen says why, for example a syntax
error with its line number.

### Explore the graph

| Action | What happens |
|---|---|
| **Click a class** | Its attributes (datatype properties) fan out as ochre diamonds and its enumeration values as green ovals. The Selection panel lists them, along with every relationship in and out. |
| **Click the class again** | They are hidden again. |
| **Click a relationship** | Shows where it came from (`rdfs:domain`/`rdfs:range`, `dcam:domainIncludes`/`rangeIncludes`, or an `owl:Restriction`) and any cardinality. |
| **Drag / scroll** | Move nodes / zoom. Double-click a node to zoom in on it. |
| **Search** (`/` to focus) | Finds classes, relationships, attributes and enumeration values, grouped by type. Click a result to jump to it. |
| **Find path** | The shortest route between two classes, or every route (up to 7 hops), drawn in crimson with everything else faded. You can ignore arrow direction and choose whether subclass links count. |
| **Display** | Show or hide relationship and subclass links, link labels and inherited attributes; open or close every class at once. |
| **Esc** | Clears the search, the path and the selection. |

How to read it:

| Looks like | Means |
|---|---|
| Blue rounded box | Class |
| Solid labelled arrow | Object property between two classes |
| Dashed arrow | Subclass of (points at the parent) |
| Dotted arrow | Link read from an `owl:Restriction` |
| Ochre diamond (dashed outline: inherited) | Datatype property, with its type, e.g. `xsd:date` |
| Green oval | Enumeration value |
| Teal outline | Current selection |
| Crimson | Path found by *Find path* |

### Save and share

**Save HTML** downloads a copy of the tool with your ontology built in. Whoever
opens it lands straight in the graph, with everything above still working, and
can still open other files. It needs no internet either.

## What it understands

Ontologies are written in many styles, so the parser looks for evidence
rather than assuming one shape.

- **Classes:** `owl:Class` and `rdfs:Class`, plus anything used in
  `rdfs:subClassOf`, as a domain or range, or in a restriction. `owl:Thing` and
  XSD datatypes are left out.
- **Relationships between classes**, from any of:
  - `rdfs:domain` and `rdfs:range`
  - `dcam:domainIncludes` and `dcam:rangeIncludes`, and their schema.org
    equivalents. Each value is a separate possible domain or range, so a
    property with three `domainIncludes` values gives three arrows.
  - `owl:Restriction`s (`someValuesFrom`, `allValuesFrom`, qualified
    cardinality, `hasValue`), also inside `owl:intersectionOf`. Cardinality
    is shown as a note, e.g. `min 1`.
  - `owl:unionOf` domains and ranges, which give one arrow per member.
- **Attributes:** datatype properties attach to their domain class, showing
  their declared type. They are passed down to subclasses and marked
  *inherited*.
- **Enumeration values:**
  - **Typed individuals**, e.g. `ex:Draft a ex:Status`. This is the DCAM and
    schema.org style, and values are sorted by label.
  - **`owl:oneOf` lists**, on the class itself or inside
    `owl:equivalentClass`. These keep the order they're written in.
- **Labels:** `rdfs:label`, then `skos:prefLabel`, then `dcterms:title`, then
  the last part of the IRI. English is preferred when there's a choice.
- **Plain `rdf:Property`** declarations, and properties with no type at all,
  are classified by their range.
- **Unplaced properties:** properties that can't be attached to any class
  aren't dropped. They stay searchable, and the statistics panel says how
  many there are.

### Limits

- **No reasoning:** only what the file states is shown. There is no
  inferred hierarchy and no imports (`owl:imports` is not followed).
- **Very large ontologies:** a few thousand classes will take a while to lay
  out.
- **Lots of instance data:** every typed instance appears as an enumeration
  value of its class. At most 40 values are drawn per class, but the Selection
  panel lists them all.
- **JSON-LD** isn't supported. Convert it to Turtle first.

## Hosting your own copy

The tool is a single static file, so it can live anywhere. To put it on GitHub
Pages from your own fork, go to *Settings ▸ Pages ▸ Deploy from a branch*, then
choose branch `main` and folder `/ (root)`.

## Development

You only need this to change the tool itself. Using it needs nothing.

```
ontovis-browser/
├── index.html              the tool (generated: do not edit by hand)
├── build.mjs               assembles index.html from the pieces below
├── src/
│   ├── viewer.html         page layout, styles and the interactive graph
│   ├── ontology-parser.js  reads RDF and builds the graph data
│   ├── app.js              start screen, opening files, Save/Open
│   ├── launch.html/.css    the start screen
│   └── style.json          colours and layout settings
├── vendor/                 vis-network 9.1.9 and N3.js, with their licences
├── examples/               the three bundled example ontologies
├── screenshots/
└── tests/
    ├── parser.test.mjs     parser output vs. recorded reference payloads
    ├── viewer.test.mjs     the built page, driven end to end in jsdom
    ├── build.test.mjs      index.html is current and self-contained
    └── fixtures/           inputs (Turtle, RDF/XML, N-Triples) + expected output
```

Requires Node.js 18 or newer.

```bash
npm install          # jsdom and n3, for the tests only
npm run build        # regenerate index.html after changing src/, vendor/ or examples/
npm test             # 24 checks
```

`npm test` fails if `index.html` is out of date, so a change can't be
committed without rebuilding.

**About the parser tests:** `tests/fixtures/expected/` holds payloads recorded
from the Python parser in
[ontology-visualiser](https://github.com/MuhammadAbdullah10/ontology-visualiser).
The three examples and an edge-case ontology are each tested in Turtle,
RDF/XML and N-Triples form, so both tools draw identical graphs. If you change
how something is parsed on purpose, make the same change there and re-record
the fixtures.

## Credits

Built on [vis-network](https://visjs.github.io/vis-network/) (Apache-2.0 / MIT)
for drawing and [N3.js](https://github.com/rdfjs/N3.js) (MIT) for reading RDF.
Their licences are in `vendor/`.

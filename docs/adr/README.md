# Architecture decision records

Each file records one significant decision: the situation, what was decided, the alternatives and the consequences. They are numbered in order and never renumbered; a decision that changes gets an amendment at the end of its record (or a new record that supersedes it).

| ADR | Decision |
|---|---|
| [0001](0001-recipe-as-ingredient-composition.md) | Recipes as a list of ingredient foods |
| [0002](0002-generic-nutrient-facts.md) | Vitamins, minerals and other nutrients as generic facts |
| [0003](0003-data-import-export.md) | Data import and export |
| [0004](0004-cup-based-portions.md) | Cup-based portions (later removed from every screen) |
| 0005, 0006 | The Android port and its database mapping: they concern the earlier native apps and are not in this repository |
| [0007](0007-cross-platform-json-interchange.md) | The JSON export format |
| [0008](0008-nutrition-label-scanning.md) | Nutrition label scanning |
| [0009](0009-web-version.md) | The web version (this repository) |
| [0010](0010-barcode-lookup.md) | Barcode lookup through Open Food Facts |

The early records (0001-0004, 0007, 0008) were written for the native iOS and Android apps; their reasoning carried over to the web app, which is why they are kept.

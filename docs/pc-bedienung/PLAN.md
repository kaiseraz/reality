# PC-Bedienung: kostenlos und lokal

Stand: 31. Dezember 2026. Eingebaut in Reality, ausgeschaltet, bis man es in der App anschaltet.

## So ist es eingebaut

1. Der Bot schreibt in einem Aufruf (`operate_desktop`), welche Schritte zu tun sind und woran man das Ergebnis erkennt.
2. Der Helfer auf dem PC macht sie. Er liest Knöpfe, Felder und Menüs als Text: im Browser über dessen Steueranschluss, in Programmen über die Bedienhilfe (AT-SPI).
3. Klare Schritte wie „Set "Höhe" to "40"“ laufen ganz ohne Modell. Nur wenn ein Schritt nicht wörtlich passt, denkt Gemma 4 E2B mit dem Deskmage-Zusatz mit. Es wird dann erst geladen (25 bis 70 s auf diesem Laptop) und nach 10 Minuten Ruhe wieder beendet.
4. Der Bot bekommt ein Bild und einen Bericht und urteilt selbst. „Fertig“ vom Helfer gilt nicht als Beweis. Kommt der Helfer nicht weiter, bedient der Bot selbst wie bisher.
5. Auskünfte aus dem Internet gibt nie das kleine Modell. `computer_browse` hat dafür `look_for`: Der Bot bekommt nur die passenden Textstellen samt Adresse und urteilt selbst. Das Heraussuchen braucht kein Modell.

Schalter: Seite „Costs“, Karte „Free clicking“. Ein Download von 3,4 GB, jede Datei wird auf das Byte geprüft. Beim Klicken mit Modell braucht es etwa 3 GB Speicher; ist weniger als 2,5 GB frei, bedient der Bot selbst.

Kostenlos ist das Klicken. Der Bot plant und beurteilt weiter mit seinem Modell, und das verbraucht Guthaben.

## Wie gut es ist

Fünf neue Schlusstests mit je 28 Aufgaben (20 Webseiten, 8 Programme): vorher versiegelt, Code eingefroren, ein Durchlauf. Nach jedem wurden die Fehler behoben.

| Schlusstest | Webseiten | Programme | Zusammen |
| ----------- | --------- | --------- | -------- |
| A           | 16 von 20 | 5 von 8   | 21 / 28  |
| B           | 15 von 20 | 7 von 8   | 22 / 28  |
| C           | 18 von 20 | 5 von 8   | 23 / 28  |
| D (schwer)  | 9 von 20  | 6 von 8   | 15 / 28  |
| E (schwer)  | 15 von 20 | 7 von 8   | 22 / 28  |

D und E sind absichtlich schwerer: 400 Zeilen, Seite in der Seite, Kalender, Rückfragen des Browsers, Ordnerbäume, mehrdeutige Einträge, mehrere Fenster.

- **Die ehrliche Zahl für nie Gesehenes ist 22 bis 23 von 28 (C und E).** In E war eine Aufgabe (y17) von der Testseite falsch gebaut, sie zählt trotzdem als Fehler. In D bestellte der Helfer einmal die falsche Zeile, in E stornierte er einmal eine von zwei gleichen Buchungen. Seitdem hält er an und fragt, welche gemeint ist.
- Alle 5 Fehler aus C sind danach behoben und einzeln wiederholt, das ist aber kein neuer Schlusstest. Ein Fehler (w01) lag an der Prüfung, nicht am Helfer. Bei einer Aufgabe (w17) konnte die Prüfung nicht scheitern, sie ist also kein Beleg.
- In A und B meldete der Helfer einige Male fälschlich „fertig“, und in B drückte er zweimal den Knopf der falschen Zeile. Seitdem gibt es eine Sperre: Ist der genannte Eintrag nicht zu sehen, wird in keiner anderen Zeile gedrückt. In C kam beides nicht vor.
- Bekannte Aufgaben am Ende (B bis E noch einmal, mit dem Endstand): Webseiten 80 von 80, Programme 28 von 28. Das zeigt nur, dass nichts zurückgefallen ist.
- **Nie doppelt drücken:** Antwortete eine Seite langsam, bestellte der Helfer im Test zweimal. Jetzt wartet er bis zu 7 s und drückt denselben Knopf nur wieder, wenn etwas Neues eingetragen ist. Geprüft mit 0,3 bis 9 s Verzögerung.
- Tempo: Webseiten im Schnitt 7 bis 9 s, klare Schritte 1 bis 2 s, Programme 5 bis 38 s, dazu einmal das Laden.
- Textstellen: Bei 25 von 28 Fragen war die Antwort dabei, mit rund 2.750 Zeichen statt 19.089 (dort 14 von 28).
- In der App geprüft: einschalten, laden, Formular (4 s, ohne Modell), Zylinder in FreeCAD mit richtigen Maßen gespeichert, ausschalten beendet das Modell. Der Bot folgte dabei einem festen Drehbuch, um kein Guthaben zu verbrauchen.

## Noch offen

- Mit einem echten Bot (Claude, rund 0,40 $) nur vier Aufgaben: Urlaubsformular, deutsches Terminformular, Ticket und Schraube in FreeCAD, alle richtig. Der Helfer braucht für 7 Formularschritte etwa 2 s.
- Nur auf diesem Laptop getestet (Windows, i5-1145G7, 16 GB). Mac, Linux und Windows auf ARM sind vorbereitet, aber nie gelaufen.
- Nicht gemessen: Zeichnen in KiCad, eingebettete Seiten von fremden Adressen, Anmeldungen.
- Rückfragen des Browsers beantwortet der Helfer nur, wenn der Plan die Antwort nennt. Sonst wird abgelehnt und der Bot gefragt.

## Wie es dazu kam

Alles ab hier ist der Weg dorthin, mit den Zahlen von damals.

### Der Kandidat: „Kopf und Hände“

- **Kopf (Claude Sonnet 5.6):** bekommt den Bildschirm als Liste (Knöpfe, Felder, Menüs mit Namen) statt als Foto und plant viele Schritte auf einmal.
- **Hände (lokales Programm, kein KI-Modell):** führen den Plan auf dem PC des Nutzers aus. Jeder Klick ist kostenlos. Vor jedem Klick prüfen sie, ob das Element wirklich da ist. Wenn nicht, wird nicht geraten: Sie halten an und fragen den Kopf.

Beispiel Formular: 9 Schritte in einem Plan, 4,6 s, 0,9 Cent.

### Messung

| Gleiche Aufgaben                  | Heute          | Neu            |
| --------------------------------- | -------------- | -------------- |
| 6 Aufgaben im Browser, im Schnitt | 10,5 s, 3,6 ct | 2,9 s, 0,6 ct  |
| 3 Aufgaben in FreeCAD/KiCad       | 23,2 s, 8,4 ct | 15,7 s, 2,2 ct |

Endstand, Zahl der richtigen Aufgaben:

- Browser: 18 von 18 (Übungsseiten und echte Seiten)
- Nie gesehene Aufgaben mit Recherche: 12 von 12, im Schnitt 3,9 s
- FreeCAD und KiCad: 4 von 4, zweimal hintereinander (danach kam noch eine kleine Regel für Auswahllisten dazu; mit ihr liefen nur die Browser-Aufgaben erneut)

Grenzen der Messung:

- „Heute“ lief jeweils nur einmal und mit kurzer Anweisung statt der langen der Bots.
- An den 18 Browser- und 4 Programm-Aufgaben wurde entwickelt. Unabhängig sind nur die 12 neuen.
- Eine der 9 Vergleichsaufgaben (KiCad-Projekt anlegen) war einmal langsamer als heute: 17,3 s statt 15,5 s, beim zweiten Mal 10,4 s.
- Bei Recherche kennt Sonnet manche Antwort schon. Es hat die Seiten trotzdem geöffnet und gelesen.

### Das kleine lokale Modell

Getestet auf diesem Laptop (ohne Grafikkarte):

| Modell                      | Ergebnis                                                      |
| --------------------------- | ------------------------------------------------------------- |
| Gemma E2B + Deskmage-Zusatz | allein 10 von 18 Aufgaben, 1,5 s pro Antwort, 3,4 GB Download |
| Qwen 3.5 2B                 | 13 von 52 Einzelklicks richtig (Gemma: 40)                    |
| Mage 4B                     | 11 s pro Antwort, kein brauchbarer Schritt                    |
| Holo 0,8B                   | kein brauchbarer Schritt                                      |

Als Helfer neben Sonnet brachte Gemma nichts: 18 von 18 mit und ohne, aber 4,5 s mit und 4,1 s ohne. Zweimal wählte es das falsche Element.

#### Zweite Suche (30. Dezember, mittags)

Die Modelle saßen diesmal genau auf Sonnets Platz: gleiche Liste, gleiche Hände, Antworten in Kurzschrift. Zeitgrenze pro Lauf, deshalb schaffte keines alle 18 Aufgaben.

| Modell                | Liest / schreibt (Tokens pro s) | Ergebnis im letzten Lauf                                       |
| --------------------- | ------------------------------- | -------------------------------------------------------------- |
| Gemma 4 E4B (5,2 GB)  | 312 / 8                         | 2 von 5 richtig, Formular 18 s (Sonnet 4,6 s)                  |
| Qwen 3.5 4B (2,7 GB)  | 74 / 9                          | 1 von 3 richtig, Formular 50 s                                 |
| Gemma E2B ohne Zusatz | 717 / 15                        | 0 von 7; mit etwas anderen Regeln davor 3 von 9 und 5 von 9    |
| WebBrain Granite 7B   | 103 / 16                        | 0 von 1, Formular 31 s mit Fehler                              |
| LFM2.5 8B             | 453 / 23                        | 0 von 5 ohne Nachdenken; mit Nachdenken über 70 s ohne Antwort |
| Nemotron Bolt E4B     | 145 / 5                         | nur Tempo gemessen, zu langsam                                 |

Nicht möglich auf 16 GB: Qwen4 35B (mindestens 13 GB plus 22 GB Zusatztabelle).

#### Gratis-Test: Gemma E2B mit Deskmage-Zusatz und neuen Händen

Ohne Sonnet, 0 Cent. Die Hände blättern selbst durch Listen und legen Gemma die passenden Stellen langer Seiten vor.

| Aufgaben                                     | Richtig                                              |
| -------------------------------------------- | ---------------------------------------------------- |
| 18 bekannte (daran wurden die Hilfen gebaut) | 17, im zweiten Lauf 16 (vorher 10), 6,5 s je Aufgabe |
| 12 neue, meist Recherche                     | 4                                                    |
| 8 neue, nur Bedienen                         | 4                                                    |

Im zweiten Lauf zählte das Testprogramm 17, die Antwort bei GitHub war aber falsch (27.1.0-dev statt 26.3).

Das größte Problem: Bei 11 der 12 Fehler in den neuen Aufgaben meldete Gemma trotzdem „fertig“. FreeCAD und KiCad wurden damit nicht getestet.

#### Zweite Gratis-Runde: Warten, Nachlesen mit Quelle, Prüfung vor „fertig“

Nur Gemma E2B (Bedienen mit Deskmage-Zusatz, Nachlesen ohne), 0 Cent.

| Aufgaben                                                       | Richtig                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------ |
| 20 frische, vorher festgelegt, ein Durchlauf, Code eingefroren | **12** (Bedienen 7 von 10, Nachschlagen 5 von 10), 21 s je Aufgabe |
| 18 bekannte                                                    | 16; die zwei Fehler danach bearbeitet, nur einer nachgeprüft       |
| FreeCAD und KiCad                                              | 1 von 4                                                            |

Von den 8 Fehlern im Schlusstest hat es 6 selbst gemerkt (angehalten oder „weiß ich nicht“), 2 meldete es falsch als fertig: Taste K und die gmsh-Version (falsche Debian-Ausgabe). Das Ziel, 18 von 20 und kein falsches „fertig“, ist verfehlt.

Nach dem Schlusstest sind die 20 Aufgaben verbraucht: Für neue Runden neue Aufgaben schreiben. llama-server mit `--cache-ram 0` starten, sonst wächst der Speicher.

**Folge (Vorschlag, vom User am 30.12. abgelehnt, weil Sonnet Guthaben verbraucht):** Zum Release ohne lokales Modell. Das Klicken ist lokal und kostenlos, das Planen kostet ungefähr 1 bis 2 Cent pro Aufgabe. Der Platz für ein lokales Modell bleibt frei; ein neues Modell muss dieselben Aufgaben bestehen.

#### Dritte Gratis-Runde: fünf weitere Schlusstests (30. Dezember, abends)

Wieder nur Gemma E2B, 0 Cent. Jeder Schlusstest: neue Aufgaben, vorher versiegelt, Code eingefroren, ein Durchlauf. Danach wurden die Fehler behoben und die Aufgaben zu Übungsaufgaben.

| Schlusstest | Browser (von 20) | Programme    |
| ----------- | ---------------- | ------------ |
| 1           | 12               | 1 von 4      |
| 2           | 16               | 5 von 6      |
| 3           | 15               | 3 von 6      |
| 4           | 15               | 5 von 6      |
| 5           | 18               | 6 von 6      |
| 6           | 13               | 2 von 6 (\*) |

(\*) Alle vier FreeCAD-Aufgaben scheiterten, weil nach einem Neustart des Containers die Bedienhilfe auf zwei Leitungen lief. Nach der Reparatur in `desk.sh`, ohne Änderung am Ablauf, waren alle vier richtig. Das ist eine Wiederholung und kein Schlusstest-Ergebnis.

Schlusstest 2 bis 6 im Browser zusammen: **77 von 100**. Bekannte Aufgaben: 159 von 161 im Browser, 26 von 26 in Programmen. Auf Bekanntes zu üben hebt also die bekannten Aufgaben, nicht verlässlich die neuen.

In Schlusstest 6 meldete Gemma alle 7 Browser-Fehler als „fertig“. Beispiele: 1994 statt 1991 für den ersten Linux-Kernel, der Preis vom Nachbarartikel, „Edit“ beim falschen Ticket. Zwei der 7 sind Grenzfälle (Antwort „Diesel“ ohne Vornamen; eine Mitarbeiterzahl von einer fremden Seite, wo „weiß ich nicht“ erwartet war).

Eine zweite Prüfung für Datumsfragen durch Gemma selbst lag bei 12 von 17 und ist wieder draußen.

**Ergebnis:** Das Ziel (18 von 20 und kein falsches „fertig“) ist verfehlt. Programme bedienen klappt meist und lässt sich am Ergebnis prüfen (Datei da, Fenster offen). Auskünfte von fremden Webseiten sind mit diesem Modell nicht verlässlich.

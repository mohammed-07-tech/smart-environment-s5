# Architecture et flux de Smart Environment

Le déploiement local comprend six services. Le navigateur accède au tableau de bord par Nginx sur la boucle locale. Le backend rejoint le réseau web et le réseau interne. Le courtier et la base de données restent privés.

```mermaid
flowchart LR
  U[Navigateur opérateur] <-->|HTTP loopback| D
  subgraph W[Réseau web Compose]
    D[dashboard / Nginx + Chart.js]
  end
  D <-->|REST /api sur réseau web| B[backend / FastAPI]
  subgraph I[Réseau interne Compose]
    S[simulator / capteurs et ventilateurs] <-->|MQTT device| M[broker / Mosquitto]
    G[gateway / traitement edge] <-->|MQTT device et platform| M
    P[database / PostgreSQL]
  end
  M <-->|MQTT platform sur réseau interne| B
  B <-->|SQL sur réseau interne| P
  P --- PV[(postgres_data)]
  S --- SV[(simulator_state)]
```

| Composant | Responsabilité |
|---|---|
| Simulateur Python/Paho | Produit les mesures et applique les ordres absolus ON/OFF aux ventilateurs virtuels. |
| Mosquitto | Transporte les messages sur des topics protégés par compte et ACL. |
| Passerelle Python/Paho | Vérifie, normalise, déduplique la télémétrie et achemine les messages. |
| FastAPI | Évalue fraîcheur, seuils, alertes et priorités AUTO/MANUAL, et corrèle les commandes aux retours d’état. |
| PostgreSQL | Stocke les mesures, événements, réglages, sessions et résultats de commandes. |
| Nginx et Chart.js | Servent l’interface locale, les graphiques et le proxy de même origine vers l’API. |

## Échanges et identité

Les six topics utilisent QoS 1 et `retain=false`. Remplacer `{room}` par `classroom_a`, `lab_b` ou `office_c`. L’abonnement peut utiliser `+` à cet emplacement. L’identifiant de l’objet est `{room}_node`.

| Topic | Producteur → consommateur |
|---|---|
| `smartenv/device/{room}/telemetry` | Simulateur → passerelle |
| `smartenv/platform/{room}/telemetry` | Passerelle → backend |
| `smartenv/platform/{room}/command` | Backend → passerelle |
| `smartenv/device/{room}/command` | Passerelle → simulateur |
| `smartenv/device/{room}/state` | Simulateur → passerelle |
| `smartenv/platform/{room}/state` | Passerelle → backend |

```mermaid
sequenceDiagram
  participant S as Simulateur
  participant M as Mosquitto
  participant G as Passerelle
  participant B as Backend
  participant P as PostgreSQL
  S->>M: device/telemetry
  M->>G: Mesure brute
  G->>M: platform/telemetry validée
  M->>B: Mesure normalisée
  B->>P: Mesure, alerte et éventuelle commande
  B->>M: platform/command
  M->>G: Ordre horodaté et expirant
  G->>M: device/command
  M->>S: ON ou OFF
  S->>M: device/state avec command_id
  M->>G: État effectivement appliqué
  G->>M: platform/state
  M->>B: Retour corrélé
  B->>P: Résultat et historique
```

## Contrat JSON v1

Le tronc commun contient `schema_version` (entier 1), `message_id` (UUID), `room_id`, `device_id`, `timestamp` (ISO 8601 UTC avec suffixe Z) et `values` (objet).

| Message | Champs et validation |
|---|---|
| Télémesure | `temperature_c` de 0 à 50 °C, `humidity_pct` de 0 à 100 % RH et `co2_ppm` entier de 0 à 3000. Le gateway arrondit les deux premières mesures au dixième et peut ajouter `gateway_received_at`. |
| Commande | `values.ventilation` vaut ON ou OFF. `expires_at` est une date UTC strictement postérieure à l’émission. Le UUID du message identifie aussi la commande. |
| Retour | `values.ventilation` contient l’état réel, `result` vaut `applied`, `rejected` ou `reported`, et `command_id` corrèle les résultats de commande. L’état périodique utilise un identifiant de commande nul. Un rejet exige `reason`. |

```json
{"schema_version":1,"message_id":"3e781613-1577-42b3-8093-8c2b8924b462","room_id":"classroom_a","device_id":"classroom_a_node","timestamp":"2026-12-15T20:45:12Z","values":{"temperature_c":23.0,"humidity_pct":52.0,"co2_ppm":1550}}
```

La commande et le retour ci-dessous présentent une corrélation par UUID. L’état retourné conserve son propre identifiant de message.

```json
{"schema_version":1,"message_id":"3e781613-1577-42b3-8093-8c2b8924b463","room_id":"classroom_a","device_id":"classroom_a_node","timestamp":"2026-12-15T20:45:13Z","expires_at":"2026-12-15T20:45:18Z","values":{"ventilation":"ON"}}
```

```json
{"schema_version":1,"message_id":"3e781613-1577-42b3-8093-8c2b8924b464","room_id":"classroom_a","device_id":"classroom_a_node","timestamp":"2026-12-15T20:45:14Z","command_id":"3e781613-1577-42b3-8093-8c2b8924b463","result":"applied","values":{"ventilation":"ON"}}
```

La passerelle conserve l’identifiant et la date d’origine. Elle supprime les doublons pendant l’envoi puis pendant 60 secondes après l’acquittement, avec un maximum de 1 000 identifiants. Le backend persiste le UUID pour dédupliquer après redémarrage. Une mesure plus ancienne reste dans l’historique sans remplacer la mesure récente. Les commandes expirées sont rejetées. Deux secondes de tolérance à l’émission couvrent le décalage d’horloge, sans prolonger l’expiration.

## Données, règles et sécurité

Les mesures et les états sont indexés par salle et horodatage. Une contrainte unique limite les alertes ouvertes à une par salle. Les transitions restent consultables après résolution. Chaque commande conserve sa cible, ses échéances et son résultat, séparément du dernier état déclaré. Voir le [modèle PostgreSQL et l’API REST](BACKEND.md).

Le backend calcule la sévérité maximale des trois indicateurs et conserve les transitions. En AUTO, 26 °C ou 1 000 ppm suffisent pour demander ON. La demande OFF exige une température strictement inférieure à 25 °C **et** un CO₂ strictement inférieur à 900 ppm. L’humidité contribue aux alertes. Le mode MANUAL conserve le choix de l’opérateur jusqu’au retour à AUTO. Trois périodes sans télémesure fraîche rendent la salle périmée et suspendent de nouvelles décisions AUTO.

Les ACL séparent les comptes. PostgreSQL exige SCRAM pour TCP. L’API protège ses opérations avec une session, et les écritures requièrent un jeton CSRF. Le compte opérateur utilise un hachage scrypt salé. Le cookie HTTP local est HttpOnly et SameSite Strict. Les secrets restent dans le fichier local `.env`, exclu du dépôt et de la remise. [Vérifications et limites](RELEASE_VERIFICATION.md)

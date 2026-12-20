# Smart Environment

Plateforme IoT locale du module Cloud Computing et Internet des Objets, S5 Informatique Appliquée, sujet 1. Trois salles simulées publient des mesures de température, d’humidité relative et de CO₂. Un opérateur suit les alertes et l’historique et peut régler les seuils ou commander les ventilateurs virtuels.

## Sommaire

- [Fonctionnalités](#fonctionnalités)
- [Architecture](#architecture)
- [Documentation](#documentation)
- [Prérequis](#prérequis)
- [Installation et démarrage](#installation-et-démarrage)
- [Tests et assistance](#tests-et-assistance)
- [Résultats et limites](#résultats-et-limites)

![Tableau de bord Smart Environment avec trois salles, les mesures courantes et l’état des ventilateurs](docs/evidence/batch6-dashboard.png)

## Fonctionnalités

- Mesures horodatées, niveaux Normal, Attention et Critical, détection des salles hors ligne et historique par période.
- Régulation automatique avec hystérésis de température et de CO₂, retour d’état de l’actionneur et commande manuelle avec retour à AUTO.
- Comparaison des salles, seuils éditables par salle et accès opérateur authentifié.

## Architecture

```mermaid
flowchart LR
  Browser[Navigateur] <-->|HTTP local| Dashboard[Nginx et Chart.js]
  Dashboard <-->|REST| Backend[FastAPI]
  Backend <-->|SQL| Database[PostgreSQL]
  Backend <-->|MQTT platform| Broker[Mosquitto]
  Gateway[Passerelle] <-->|MQTT device et platform| Broker
  Simulator[Simulateur] <-->|MQTT device| Broker
```

La passerelle valide et normalise la télémétrie. Le backend décide des alertes et des commandes. Le simulateur renvoie l’état réel du ventilateur. [Flux, topics et formats JSON](docs/ARCHITECTURE.md) · [Alerte Critical et ventilation confirmée](docs/evidence/batch6-critical-auto.png)

## Documentation

- [Architecture et flux](docs/ARCHITECTURE.md) et [spécification approuvée](docs/SPECIFICATION.md)
- [Simulateur](docs/SIMULATOR.md), [passerelle](docs/GATEWAY.md), [données et API](docs/BACKEND.md), [tableau de bord](docs/DASHBOARD.md)
- [Démonstration](docs/DEMONSTRATION.md), [résultats des tests](docs/RELEASE_VERIFICATION.md), [sujet officiel](docs/Projet_Cloud_IoT_S5.pdf) et [inventaire de remise](docs/ACADEMIC_SUBMISSION.md)

## Prérequis

- Git pour le suivi et le test d’exclusion des secrets. Pour une archive sans dépôt, `git init` suffit avant les tests de vérification.
- Docker avec moteur Linux **x86-64** et Docker Compose v2 compatible avec les contextes de build additionnels et `up --wait`. Les essais ont utilisé Windows Docker Desktop, Docker CLI 28.5.1 et Compose 2.40.2.
- Bun pour générer les secrets et exécuter les tests, vérifié avec Bun 1.4.5. Chrome est le navigateur vérifié. Un accès à Docker Hub est nécessaire si les images de base épinglées sont absentes du cache. L’installation des dépendances de test Bun peut nécessiter l’accès à un registre. Les roues Python et Chart.js sont inclus.

## Installation et démarrage

Depuis la racine du projet extrait, exécuter une seule fois `bun config/init-env.ts` si le fichier `.env` est absent. Le script génère cinq secrets locaux et refuse d’écraser un fichier existant.

```sh
bun config/init-env.ts
docker compose config --quiet
docker compose up -d --build --wait
docker compose ps
```

Ouvrir [le tableau de bord local](http://127.0.0.1:8080/), puis se connecter avec le compte `operator` et le mot de passe configuré par `OPERATOR_PASSWORD`. PostgreSQL enregistre le hachage à la première initialisation. Une modification du fichier `.env` ne change pas le mot de passe du compte déjà créé.

| Variable | Valeur par défaut ou rôle |
|---|---|
| `MQTT_SIMULATOR_PASSWORD`, `MQTT_GATEWAY_PASSWORD`, `MQTT_BACKEND_PASSWORD` | Secrets distincts des trois comptes MQTT |
| `POSTGRES_PASSWORD`, `OPERATOR_PASSWORD` | Accès à PostgreSQL et initialisation du compte opérateur |
| `DASHBOARD_PORT` | `8080`, publié sur `127.0.0.1` |
| `SIMULATOR_INTERVAL`, `SIMULATOR_SCENARIO` | `5` secondes et `normal` |
| `COMMAND_VALIDITY`, `COMMAND_TIMEOUT` | `5` secondes chacun |
| `SESSION_SECURE` | `0` pour HTTP local. Utiliser `1` derrière une terminaison TLS. |

`docker compose stop` arrête les services et conserve les volumes. `docker compose up -d --wait` reprend l’instance.

## Tests et assistance

```sh
bun install --frozen-lockfile
docker compose exec -T simulator python -m unittest -v test_model
docker compose exec -T gateway python -m unittest -v test_router
docker compose exec -T backend python -m unittest -v test_rules
bun tests/dashboard.ts
```

Exécuter les suites qui changent l’état uniquement sur une instance d’essai. Le [protocole de vérification](docs/RELEASE_VERIFICATION.md) donne l’ordre complet, notamment l’arrêt temporaire du backend pour les tests MQTT de bas niveau. [Guide de démonstration](docs/DEMONSTRATION.md)

| Symptôme | Vérification |
|---|---|
| Compose signale une variable obligatoire | Vérifier l’existence du fichier `.env` local et les cinq noms du modèle. Utiliser `docker compose config --quiet` pour éviter d’afficher les secrets. |
| Le tableau de bord est inaccessible | Vérifier l’état des six services, le port configuré et une éventuelle occupation locale de ce port. |
| La connexion échoue après un changement de mot de passe dans `.env` | Le compte existant utilise le hachage initial dans PostgreSQL. Pour un essai avec un autre compte initial, employer un projet Compose et des volumes distincts. |
| Une salle reste hors ligne ou une commande expire | Consulter `docker compose logs --tail 50 broker gateway simulator backend`. Une remise en ligne exige une nouvelle télémesure valide. |
| Le CLI Docker manque de mémoire sur Windows | Dans PowerShell, définir `$env:GOMAXPROCS='2'` et `$env:GOGC='30'`, puis relancer la commande. |
| L’image de base ne se télécharge pas | Vérifier l’accès à Docker Hub ou la présence des images épinglées dans le cache local. |

## Résultats et limites

Le candidat `batch6-rc1` a validé **13/13 exigences fonctionnelles** et **7/8 exigences non fonctionnelles**. La couverture navigateur porte sur Chrome. La construction hors ligne cible les conteneurs Linux x86-64 et a été testée avec Docker Desktop sous Windows. Un hôte Linux natif distinct reste à vérifier. Les mesures et la ventilation sont simulées.

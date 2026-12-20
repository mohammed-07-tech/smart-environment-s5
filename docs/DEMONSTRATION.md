# Démonstration de Smart Environment

Prévoir environ huit minutes sur une instance d’essai. Commencer avec les seuils d’origine, la salle de cours en AUTO et six services sains. La démonstration produit des données de test dans les volumes du projet choisi.

## Préparation

```powershell
$env:COMPOSE_PROJECT_NAME='smart_environment_batch6_demo'
$env:DASHBOARD_PORT='18083'
$env:GOMAXPROCS='2'
$env:GOGC='30'
docker compose up -d --build --wait
docker compose ps
```

Ouvrir [le tableau de bord](http://127.0.0.1:18083/), se connecter en tant que `operator` avec le secret local, puis attendre une mesure fraîche par salle. En mode normal, les trois salles affichent **Normal** et les ventilateurs sont **OFF**.

## Séquence à présenter

| Étape | Action et preuve à observer |
|---|---|
| 1. Conditions normales | Montrer les trois cartes, leur horodatage et les unités. La salle de cours a davantage de CO₂, le laboratoire est plus chaud, et le bureau est plus stable. |
| 2. Dégradation et commande | Publier 1 100 ppm, puis 1 550 ppm pour `classroom_a`. Attendre l’état Attention et l’acquittement réel ON avant la deuxième publication. À 1 550 ppm la carte indique Critical, le ventilateur réel reste ON, et l’alerte cite le CO₂. |
| 3. Hystérésis et récupération | Publier 950 ppm. La salle revient à Normal, tandis que le ventilateur reste ON. Publier 800 ppm à 23 °C. Attendre la confirmation OFF. |
| 4. Historique et comparaison | Actualiser, choisir la salle de cours, le CO₂ et la dernière heure. Montrer le pic et les transitions d’alerte, puis comparer min/moyenne/max sur la même période. |
| 5. Seuils | Dans Thresholds, tenter de mettre la récupération CO₂ à 1 000, ce que l’interface refuse. Modifier ensuite le seuil d’attention de 1 000 à 1 050 ppm, enregistrer et actualiser. Remettre 1 000 ppm à la fin. |
| 6. Ventilation manuelle | Utiliser Manual ON puis Manual OFF. À chaque étape, attendre que l’état réel corresponde et que Confirmed s’affiche. Sélectionner Return to AUTO et vérifier le mode AUTO. |

Pour les étapes 2 et 3, espacer les télémesures naturelles sans déconnecter l’actionneur. Sur cette instance d’essai, les autres salles peuvent apparaître périmées pendant la séquence contrôlée. Maintenir la température injectée à 23 °C et l’humidité à 52 %.

```powershell
$env:SIMULATOR_INTERVAL='120'
docker compose up -d --no-deps --wait simulator

function Send-DemoCO2([int]$ppm) {
  $payload = @{
    schema_version=1
    message_id=[guid]::NewGuid().ToString()
    room_id='classroom_a'
    device_id='classroom_a_node'
    timestamp=[DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
    values=@{temperature_c=23; humidity_pct=52; co2_ppm=$ppm}
  } | ConvertTo-Json -Compress
  $payload | docker compose exec -T broker sh -c 'exec mosquitto_pub -u simulator -P "$MQTT_SIMULATOR_PASSWORD" -q 1 -t smartenv/device/classroom_a/telemetry -s'
  if ($LASTEXITCODE -ne 0) { throw 'La publication MQTT de démonstration a échoué.' }
}
```

Appeler successivement `Send-DemoCO2 1100`, `Send-DemoCO2 1550`, `Send-DemoCO2 950` et `Send-DemoCO2 800`. Observer le résultat avant de passer à la valeur suivante. Après la récupération, rétablir la cadence normale.

```powershell
Remove-Item Env:SIMULATOR_INTERVAL
docker compose up -d --no-deps --wait simulator
```

Si la démonstration est reproduite automatiquement, configurer `CHROME_PATH` et exécuter le [scénario navigateur RC1](RELEASE_VERIFICATION.md#browser-demonstration). Il pilote l’instance réelle et capture les écrans aux points de contrôle. Les [captures de référence](evidence/) aident à expliquer les résultats observés.

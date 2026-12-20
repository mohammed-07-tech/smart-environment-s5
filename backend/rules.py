def evaluate(reading, limits):
    indicators = {}
    for field, prefix, unit in (("temperature_c", "temp", "°C"), ("co2_ppm", "co2", "ppm")):
        value = float(reading[field])
        for level in ("critical", "attention"):
            bound = limits[f"{prefix}_{level}"]
            if value >= bound:
                indicators[field] = dict(value=value, limit=bound, unit=unit, severity=level.title())
                break
    humidity = float(reading["humidity_pct"])
    for level in ("critical", "attention"):
        low, high = (limits[f"rh_{level}_{side}"] for side in ("low", "high"))
        if not low <= humidity <= high:
            indicators["humidity_pct"] = dict(value=humidity, limit=low if humidity < low else high,
                                              unit="% RH", severity=level.title())
            break
    if any(item["severity"] == "Critical" for item in indicators.values()):
        return "Critical", indicators
    return ("Attention" if indicators else "Normal"), indicators


def automatic(reading, limits, previous):
    temperature, co2 = reading["temperature_c"], reading["co2_ppm"]
    if temperature >= limits["temp_attention"] or co2 >= limits["co2_attention"]:
        return "ON"
    if temperature < limits["temp_recovery"] and co2 < limits["co2_recovery"]:
        return "OFF"
    return previous

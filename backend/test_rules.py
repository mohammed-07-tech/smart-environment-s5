import unittest
from datetime import datetime, timedelta, timezone

from engine import STALE_AFTER, fresh
from rules import automatic, evaluate

LIMITS = dict(temp_recovery=25, temp_attention=26, temp_critical=30, co2_recovery=900,
              co2_attention=1000, co2_critical=1500, rh_critical_low=25, rh_attention_low=35,
              rh_attention_high=65, rh_critical_high=75)


def reading(temperature=23, humidity=50, co2=800):
    return dict(temperature_c=temperature, humidity_pct=humidity, co2_ppm=co2)


class Rules(unittest.TestCase):
    def test_boundaries_and_precedence(self):
        for sample, expected in [(reading(), "Normal"), (reading(26), "Attention"),
                                 (reading(30), "Critical"), (reading(co2=1000), "Attention"),
                                 (reading(co2=1500), "Critical"), (reading(humidity=65), "Normal"),
                                 (reading(humidity=75), "Attention"), (reading(humidity=76), "Critical"),
                                 (reading(26, 24), "Critical"), (reading(humidity=25), "Attention"),
                                 (reading(humidity=35), "Normal")]:
            with self.subTest(sample=sample):
                self.assertEqual(evaluate(sample, LIMITS)[0], expected)

    def test_hysteresis_and_humidity(self):
        for sample, previous, expected in [(reading(co2=1000), "OFF", "ON"),
                                          (reading(26), "OFF", "ON"),
                                          (reading(co2=900), "ON", "ON"),
                                          (reading(25), "ON", "ON"),
                                          (reading(24.9, 70, 899), "ON", "OFF"),
                                          (reading(humidity=80), "OFF", "OFF")]:
            self.assertEqual(automatic(sample, LIMITS, previous), expected)

    def test_staleness_at_cutoff(self):
        at = datetime.now(timezone.utc)
        sample = {"timestamp": at, "received_at": at}
        self.assertTrue(fresh(sample, at + STALE_AFTER - timedelta(microseconds=1)))
        self.assertFalse(fresh(sample, at + STALE_AFTER))
        self.assertFalse(fresh(dict(sample, timestamp=at - STALE_AFTER), at))

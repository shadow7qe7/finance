"""Curated listing boundaries; evidence is in docs/review-history-findings-2026-09-27.md.

These are market listing intervals, not a claim of no OTC trading.
"""
import pandas as pd

LISTINGS = {
    "036220": {"name": "오상헬스케어", "current_start": "2024-03-13", "past_market": "KOSDAQ",
               "unlisted_start": "2016-05-06", "boundary_verified": True},
    "101970": {"name": "우양에이치씨", "current_start": "2025-03-28", "past_market": "KOSDAQ",
               "unlisted_start": "2015-03-17", "boundary_verified": True},
    "198940": {"name": "한주라이트메탈", "current_start": "2023-01-19", "past_market": "KONEX",
               "unlisted_start": None, "boundary_verified": False},
}


def expected_sessions(calendar, ticker):
    info = LISTINGS.get(ticker)
    if info and info["boundary_verified"]:
        return calendar[(calendar < pd.Timestamp(info["unlisted_start"])) |
                        (calendar >= pd.Timestamp(info["current_start"]))]
    return calendar


def annotate(frame, ticker, market):
    frame = frame.copy()
    frame["listing_segment"] = "observed_history"
    frame["historical_market"] = market
    info = LISTINGS.get(ticker)
    if info:
        current = frame.date >= pd.Timestamp(info["current_start"])
        frame["listing_segment"] = current.map({True: "current_listing", False: "prior_listing"})
        frame.loc[~current, "historical_market"] = info["past_market"]
    return frame

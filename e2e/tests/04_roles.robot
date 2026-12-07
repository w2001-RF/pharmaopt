*** Settings ***
Documentation       Default POS rights: a cashier (agent@demo.com) sells, but cannot give a
...                 discount, cancel a sale or change the register settings.
Resource            ../resources/pharmaopt.resource
Suite Setup         Start Browser
Test Setup          Open Fresh App
Test Teardown       Close App


*** Test Cases ***
Cashier Can Sell Without A Discount Field
    Login As Agent
    Open Register
    Add First Product To Ticket
    Open Payment
    Get Element Count    [data-testid=discount-input]    ==    0
    Confirm Payment

Cashier Cannot Cancel A Sale
    Login As Agent
    Open Register
    Add First Product To Ticket
    Open Payment
    Confirm Payment
    Open Latest Sale
    Get Element Count    [data-testid=cancel-invoice]    ==    0

Cashier Sees The Register Settings Read-Only
    Login As Agent
    Go To Route    settings/pos
    Wait For Elements State    [data-testid=rights-matrix]    visible
    Get Element States    [data-testid=max-discount]    contains    disabled
    Get Element States    [data-testid=receipt-header]    contains    disabled

*** Settings ***
Documentation       Dashboard and navigation to the register.
Resource            ../resources/pharmaopt.resource
Suite Setup         Start Browser
Test Setup          Open Fresh App
Test Teardown       Close App


*** Test Cases ***
New Sale Button On The Dashboard Opens The Register
    Login As Manager
    Get Text    [data-testid=dashboard-new-sale]    *=    Nouvelle vente
    Click    [data-testid=dashboard-new-sale]
    Wait Until Url Contains    invoices/new
    Wait For Elements State    [data-testid=register]    visible

F1 Opens The Register From Any Page
    Login As Manager
    Go To Route    products
    Wait For Elements State    .product-card >> nth=0    visible    timeout=30s
    Keyboard Key    press    F1
    Wait Until Url Contains    invoices/new
    Wait For Elements State    [data-testid=register]    visible

Sidebar Groups Sales Catalogue And Administration
    Login As Manager
    Get Text    .sidebar    matches    (?i)ventes
    Get Text    .sidebar    matches    (?i)catalogue
    Get Text    .sidebar    *=    Réglages de caisse

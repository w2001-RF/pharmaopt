*** Settings ***
Documentation       Login, logout and route protection.
Resource            ../resources/pharmaopt.resource
Suite Setup         Start Browser
Test Setup          Open Fresh App
Test Teardown       Close App


*** Test Cases ***
Manager Logs In And Lands On The Dashboard
    Login As Manager
    Get Text    .topbar-title    ==    Tableau de bord
    Get Text    .user-chip .role    *=    PHARMACIEN

Wrong Password Shows An Error And Stays On Login
    Login As    ${MANAGER_EMAIL}    not-the-password
    Wait For Elements State    [role=alert]    visible
    Get Url    contains    login

Logout Returns To The Login Page
    Login As Manager
    Click    button[aria-label="Déconnexion"]
    Wait Until Url Contains    login
    Go To Route    invoices/new
    Wait Until Url Contains    login

Protected Pages Redirect To Login
    FOR    ${route}    IN    dashboard    invoices    invoices/new    settings/pos    products
        Go To Route    ${route}
        Wait Until Url Contains    login
    END

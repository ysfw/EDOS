package com.edos.common.constants;

import java.util.Set;

public final class Roles {

    public static final String CITIZEN = "CITIZEN";
    public static final String OPERATOR = "OPERATOR";
    public static final String ADMIN = "ADMIN";
    public static final String ROLE_PREFIX = "ROLE_";
    public static final Set<String> ALL_ROLES = Set.of(CITIZEN, OPERATOR, ADMIN);
    public static final Set<String> SIGNUP_ROLES = Set.of(CITIZEN, OPERATOR);

    private Roles() {}
}
